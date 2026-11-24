import express, { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { config } from "./config.js";
import { User } from "./models.js";
import { requireAuth } from "./auth.js";
import { hashPassword, verifyPassword } from "./security.js";
import { createCloudinaryAvatarStorage } from "./avatar-storage.js";

const MAX_PASSWORD_LENGTH = 128;
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
const IMAGE_CONTENT_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

function profileDto(user) {
  const authMethods = [];
  if (user.googleId) authMethods.push("google");
  if (user.passwordHash) authMethods.push("password");
  else if (user.email) authMethods.push("email-code");
  const avatarUrl = user.avatar?.provider === "cloudinary" &&
    typeof user.avatar.url === "string" &&
    user.avatar.url.startsWith("https://res.cloudinary.com/")
    ? user.avatar.url
    : null;
  return {
    id: String(user._id),
    displayName: user.displayName,
    email: user.email || null,
    emailVerified: Boolean(user.verifiedAt),
    authMethods,
    hasPassword: Boolean(user.passwordHash),
    avatarUrl,
    createdAt: user.createdAt ? new Date(user.createdAt).toISOString() : null,
    updatedAt: user.updatedAt ? new Date(user.updatedAt).toISOString() : null
  };
}

export function detectImageContentType(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  return null;
}

function validPassword(password) {
  const length = typeof password === "string" ? Array.from(password).length : 0;
  return length >= 8 && length <= MAX_PASSWORD_LENGTH;
}

function isOwnedAvatar(publicId, ownerId) {
  return typeof publicId === "string" && publicId.startsWith(`meetflow/avatars/${String(ownerId)}/`);
}

export function createProfileRouter({
  UserModel = User,
  requireAuthMiddleware = requireAuth,
  avatarStorage = createCloudinaryAvatarStorage(config.cloudinary)
} = {}) {
  const router = Router();
  const passwordRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { detail: "Too many password changes. Please wait before trying again." }
  });

  router.use(requireAuthMiddleware);

  router.get("/", (req, res) => res.json({ profile: profileDto(req.user) }));

  router.patch("/", async (req, res, next) => {
    try {
      const body = req.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return res.status(400).json({ detail: "Submit profile changes as a JSON object." });
      }
      if (Object.keys(body).some(key => key !== "displayName")) {
        return res.status(422).json({ detail: "Only the display name can be changed here. Email and authentication methods are protected." });
      }
      const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
      if (!displayName || displayName.length > 60) {
        return res.status(422).json({ detail: "Display name must contain between 1 and 60 characters." });
      }
      const user = await UserModel.findByIdAndUpdate(
        req.user._id,
        { $set: { displayName } },
        { new: true, runValidators: true }
      );
      if (!user) return res.status(401).json({ detail: "Your session is no longer valid. Please sign in again." });
      return res.json({ profile: profileDto(user) });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/avatar", (req, res, next) => {
    if (!avatarStorage?.configured) {
      return res.status(503).json({ detail: "Profile photo uploads are unavailable until managed image storage is configured." });
    }
    return express.raw({ type: [...IMAGE_CONTENT_TYPES], limit: MAX_AVATAR_BYTES })(req, res, next);
  }, async (req, res, next) => {
    try {
      const contentType = String(req.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
      const actualType = detectImageContentType(req.body);
      if (!Buffer.isBuffer(req.body) || !IMAGE_CONTENT_TYPES.has(contentType) || actualType !== contentType) {
        return res.status(415).json({ detail: "Choose a valid JPEG, PNG, or WebP image." });
      }
      if (!req.body.length || req.body.length > MAX_AVATAR_BYTES) {
        return res.status(413).json({ detail: "Profile photos must be no larger than 5 MB." });
      }

      const previous = req.user.avatar;
      const uploaded = await avatarStorage.upload({ ownerId: req.user._id, buffer: req.body, contentType });
      let user;
      try {
        user = await UserModel.findByIdAndUpdate(
          req.user._id,
          { $set: { avatar: uploaded } },
          { new: true, runValidators: true }
        );
        if (!user) throw new Error("Profile owner is no longer available.");
      } catch (error) {
        await avatarStorage.delete({ publicId: uploaded.publicId }).catch(() => {});
        throw error;
      }

      if (previous?.provider === "cloudinary" && previous.publicId !== uploaded.publicId && isOwnedAvatar(previous.publicId, req.user._id)) {
        await avatarStorage.delete({ publicId: previous.publicId }).catch(error => {
          console.warn("Previous profile photo cleanup failed:", error?.code || "storage error");
        });
      }
      return res.json({ profile: profileDto(user) });
    } catch (error) {
      if (error?.name === "AvatarStorageError") {
        console.error("Profile photo storage failed:", error.code || "storage error");
        return res.status(502).json({ detail: "Could not save the profile photo. Try again later." });
      }
      return next(error);
    }
  });

  router.delete("/avatar", async (req, res, next) => {
    try {
      const previous = req.user.avatar;
      if (!previous?.publicId) return res.json({ profile: profileDto(req.user) });
      if (previous.provider !== "cloudinary" || !isOwnedAvatar(previous.publicId, req.user._id)) {
        return res.status(409).json({ detail: "The stored profile photo cannot be safely removed through this provider." });
      }
      if (!avatarStorage?.configured) {
        return res.status(503).json({ detail: "Profile photo storage is unavailable. The photo was not removed." });
      }
      try {
        await avatarStorage.delete({ publicId: previous.publicId });
      } catch (error) {
        const code = error?.code || "storage error";
        console.error("Profile photo removal failed:", code);
        return res.status(502).json({ detail: "Could not remove the profile photo. Try again later." });
      }
      const user = await UserModel.findByIdAndUpdate(
        req.user._id,
        { $unset: { avatar: 1 } },
        { new: true, runValidators: true }
      );
      if (!user) return res.status(401).json({ detail: "Your session is no longer valid. Please sign in again." });
      return res.json({ profile: profileDto(user) });
    } catch (error) {
      return next(error);
    }
  });

  router.post("/password/change", passwordRateLimit, async (req, res, next) => {
    try {
      const { currentPassword, newPassword, confirmPassword } = req.body || {};
      if (!req.user.passwordHash) {
        return res.status(409).json({ detail: "This account has no email password. Use Forgot Password to set one through your verified email, or continue with Google." });
      }
      if (typeof currentPassword !== "string" || currentPassword.length > MAX_PASSWORD_LENGTH || !await verifyPassword(currentPassword, req.user.passwordHash)) {
        return res.status(400).json({ detail: "Your current password is incorrect." });
      }
      if (!validPassword(newPassword)) {
        return res.status(422).json({ detail: "Use a new password between 8 and 128 characters." });
      }
      if (newPassword !== confirmPassword) {
        return res.status(422).json({ detail: "The new passwords do not match." });
      }
      if (await verifyPassword(newPassword, req.user.passwordHash)) {
        return res.status(422).json({ detail: "Choose a new password different from your current password." });
      }

      const passwordHash = await hashPassword(newPassword);
      const user = await UserModel.findOneAndUpdate(
        { _id: req.user._id, passwordHash: req.user.passwordHash },
        { $set: { passwordHash } },
        { new: true, runValidators: true }
      );
      if (!user) return res.status(409).json({ detail: "Your password changed in another request. Sign in again with the new password." });
      return res.json({ profile: profileDto(user), message: "Your password was changed." });
    } catch (error) {
      return next(error);
    }
  });

  return router;
}

export const profileRouter = createProfileRouter();
