import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "unit-test-jwt-secret-012345678901234567890123";
process.env.OTP_SECRET = "unit-test-otp-secret-012345678901234567890123";
process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/meetflow-test";
delete process.env.CLOUDINARY_CLOUD_NAME;
delete process.env.CLOUDINARY_API_KEY;
delete process.env.CLOUDINARY_API_SECRET;

const [{ createProfileRouter }, { hashPassword, verifyPassword }] = await Promise.all([
  import("../src/profile.js"),
  import("../src/security.js")
]);

function makeUser(overrides = {}) {
  const now = new Date("2026-11-24T10:00:00.000Z");
  return {
    _id: "user-1",
    displayName: "Avery Example",
    email: "avery@example.test",
    passwordHash: undefined,
    googleId: undefined,
    verifiedAt: now,
    termsAcceptedAt: undefined,
    avatar: undefined,
    createdAt: now,
    updatedAt: now,
    ...overrides
  };
}

function makeUserModel(user) {
  const apply = update => {
    Object.assign(user, update.$set || {});
    for (const key of Object.keys(update.$unset || {})) delete user[key];
    user.updatedAt = new Date();
    return user;
  };
  return {
    async findByIdAndUpdate(id, update) {
      return String(id) === String(user._id) ? apply(update) : null;
    },
    async findOneAndUpdate(filter, update) {
      if (String(filter._id) !== String(user._id)) return null;
      if (filter.passwordHash && filter.passwordHash !== user.passwordHash) return null;
      return apply(update);
    }
  };
}

async function openHarness({ user = makeUser(), avatarStorage = { configured: false }, authorized = true } = {}) {
  const express = (await import("express")).default;
  const app = express();
  app.use(express.json());
  app.use("/api/profile", createProfileRouter({
    UserModel: makeUserModel(user),
    requireAuthMiddleware: (req, res, next) => {
      if (!authorized) return res.status(401).json({ detail: "Please sign in to continue." });
      req.user = user;
      return next();
    },
    avatarStorage
  }));
  app.use((error, _req, res, _next) => {
    res.status(error?.status || 500).json({ detail: "Request failed." });
  });
  const { createServer } = await import("node:http");
  const server = createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    user,
    baseUrl: `http://127.0.0.1:${server.address().port}/api/profile`,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

async function jsonRequest(url, method, body) {
  return fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
}

test("profile endpoint returns safe fields for a Google account without exposing auth data", async t => {
  const user = makeUser({
    googleId: "google-profile-user",
    passwordHash: "scrypt$private-hash",
    avatar: { provider: "cloudinary", publicId: "private-id", url: "https://res.cloudinary.com/demo/image/upload/a.png" }
  });
  const harness = await openHarness({ user });
  t.after(() => harness.close());

  const response = await fetch(harness.baseUrl);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.profile.displayName, "Avery Example");
  assert.equal(body.profile.email, "avery@example.test");
  assert.deepEqual(body.profile.authMethods, ["google", "password"]);
  assert.equal(body.profile.hasPassword, true);
  assert.equal(body.profile.createdAt, "2026-11-24T10:00:00.000Z");
  assert.equal(body.profile.avatarUrl, user.avatar.url);
  assert.equal("googleId" in body.profile, false);
  assert.equal("passwordHash" in body.profile, false);
  assert.equal("termsAcceptedAt" in body.profile, false);
});

test("unauthenticated callers cannot read or update a profile", async t => {
  const harness = await openHarness({ authorized: false });
  t.after(() => harness.close());

  const read = await fetch(harness.baseUrl);
  const update = await jsonRequest(harness.baseUrl, "PATCH", { displayName: "Intruder" });
  assert.equal(read.status, 401);
  assert.equal(update.status, 401);
  assert.equal(harness.user.displayName, "Avery Example");
});

test("profile edits accept only the authenticated user's display name", async t => {
  const user = makeUser({ googleId: "google-stays-linked" });
  const harness = await openHarness({ user });
  t.after(() => harness.close());

  const forbidden = await jsonRequest(harness.baseUrl, "PATCH", {
    displayName: "Changed Name", userId: "another-user", googleId: "replacement-google-id"
  });
  assert.equal(forbidden.status, 422);
  assert.equal(user.displayName, "Avery Example");
  assert.equal(user.googleId, "google-stays-linked");

  const updated = await jsonRequest(harness.baseUrl, "PATCH", { displayName: "Changed Name" });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).profile.displayName, "Changed Name");
  assert.equal(user.googleId, "google-stays-linked");
});

test("Google-only accounts are guided to verified password setup, not assigned a guessed password", async t => {
  const user = makeUser({ googleId: "google-passwordless-user" });
  const harness = await openHarness({ user });
  t.after(() => harness.close());

  const response = await jsonRequest(`${harness.baseUrl}/password/change`, "POST", {
    currentPassword: "unknown", newPassword: "new-password", confirmPassword: "new-password"
  });
  assert.equal(response.status, 409);
  assert.match((await response.json()).detail, /Forgot Password|Google/);
  assert.equal(user.googleId, "google-passwordless-user");
  assert.equal(user.passwordHash, undefined);
});

test("password change verifies the current password and preserves a linked Google account", async t => {
  const passwordHash = await hashPassword("old-password-123");
  const user = makeUser({ passwordHash, googleId: "google-linked-password-account" });
  const harness = await openHarness({ user });
  t.after(() => harness.close());

  const incorrect = await jsonRequest(`${harness.baseUrl}/password/change`, "POST", {
    currentPassword: "wrong-password", newPassword: "new-password-123", confirmPassword: "new-password-123"
  });
  assert.equal(incorrect.status, 400);
  assert.equal(await verifyPassword("old-password-123", user.passwordHash), true);

  const changed = await jsonRequest(`${harness.baseUrl}/password/change`, "POST", {
    currentPassword: "old-password-123", newPassword: "new-password-123", confirmPassword: "new-password-123"
  });
  assert.equal(changed.status, 200);
  assert.equal(await verifyPassword("old-password-123", user.passwordHash), false);
  assert.equal(await verifyPassword("new-password-123", user.passwordHash), true);
  assert.equal(user.googleId, "google-linked-password-account");
});

test("avatar upload rejects mismatched content and reports unconfigured managed storage", async t => {
  const notConfigured = await openHarness();
  t.after(() => notConfigured.close());
  const unavailable = await fetch(`${notConfigured.baseUrl}/avatar`, {
    method: "POST", headers: { "Content-Type": "image/png" }, body: Buffer.from("not an image")
  });
  assert.equal(unavailable.status, 503);

  let uploaded = false;
  const storage = {
    configured: true,
    async upload() { uploaded = true; return { provider: "cloudinary", publicId: "meetflow/avatars/user-1/id", url: "https://res.cloudinary.com/demo/image/upload/v1/avatar.png" }; },
    async delete() {}
  };
  const harness = await openHarness({ avatarStorage: storage });
  t.after(() => harness.close());
  const mismatched = await fetch(`${harness.baseUrl}/avatar`, {
    method: "POST", headers: { "Content-Type": "image/jpeg" },
    body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  });
  assert.equal(mismatched.status, 415);
  assert.equal(uploaded, false);
  assert.equal(harness.user.avatar, undefined);
});

test("avatar upload and removal use the signed storage adapter for the authenticated account", async t => {
  const deletions = [];
  const storage = {
    configured: true,
    async upload({ ownerId, buffer, contentType }) {
      assert.equal(ownerId, "user-1");
      assert.ok(buffer.length > 0);
      assert.equal(contentType, "image/png");
      return { provider: "cloudinary", publicId: "meetflow/avatars/user-1/new-id", url: "https://res.cloudinary.com/demo/image/upload/v1/new.png" };
    },
    async delete({ publicId }) { deletions.push(publicId); }
  };
  const harness = await openHarness({ avatarStorage: storage });
  t.after(() => harness.close());

  const uploaded = await fetch(`${harness.baseUrl}/avatar`, {
    method: "POST", headers: { "Content-Type": "image/png" },
    body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  });
  assert.equal(uploaded.status, 200);
  assert.equal((await uploaded.json()).profile.avatarUrl, "https://res.cloudinary.com/demo/image/upload/v1/new.png");
  assert.equal(harness.user.avatar.publicId, "meetflow/avatars/user-1/new-id");

  const removed = await fetch(`${harness.baseUrl}/avatar`, { method: "DELETE" });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).profile.avatarUrl, null);
  assert.deepEqual(deletions, ["meetflow/avatars/user-1/new-id"]);
  assert.equal(harness.user.avatar, undefined);
});

test("avatar replacement cleans up the prior object owned by the same account", async t => {
  const oldAvatar = { provider: "cloudinary", publicId: "meetflow/avatars/user-1/old-id", url: "https://res.cloudinary.com/demo/image/upload/v1/old.png" };
  const deletions = [];
  const user = makeUser({ avatar: oldAvatar });
  const storage = {
    configured: true,
    async upload() { return { provider: "cloudinary", publicId: "meetflow/avatars/user-1/new-id", url: "https://res.cloudinary.com/demo/image/upload/v1/new.png" }; },
    async delete({ publicId }) { deletions.push(publicId); }
  };
  const harness = await openHarness({ user, avatarStorage: storage });
  t.after(() => harness.close());

  const response = await fetch(`${harness.baseUrl}/avatar`, {
    method: "POST", headers: { "Content-Type": "image/png" },
    body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  });
  assert.equal(response.status, 200);
  assert.deepEqual(deletions, [oldAvatar.publicId]);
  assert.equal(user.avatar.publicId, "meetflow/avatars/user-1/new-id");
});

test("avatar removal refuses a stored object owned by a different user", async t => {
  let deleteCalled = false;
  const user = makeUser({ avatar: { provider: "cloudinary", publicId: "meetflow/avatars/user-2/other", url: "https://res.cloudinary.com/demo/image/upload/other.png" } });
  const harness = await openHarness({
    user,
    avatarStorage: { configured: true, async upload() {}, async delete() { deleteCalled = true; } }
  });
  t.after(() => harness.close());

  const response = await fetch(`${harness.baseUrl}/avatar`, { method: "DELETE" });
  assert.equal(response.status, 409);
  assert.equal(deleteCalled, false);
  assert.ok(user.avatar);
});
