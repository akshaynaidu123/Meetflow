import { createHash, randomUUID } from "node:crypto";

const CLOUDINARY_API_ORIGIN = "https://api.cloudinary.com";

export class AvatarStorageError extends Error {
  constructor(code = "AVATAR_STORAGE_ERROR") {
    super("Managed profile photo storage could not complete the request.");
    this.name = "AvatarStorageError";
    this.code = code;
  }
}

function safeErrorCode(value) {
  const code = String(value || "AVATAR_STORAGE_ERROR");
  return /^[A-Z0-9_]{1,32}$/.test(code) ? code : "AVATAR_STORAGE_ERROR";
}

function signParameters(parameters, apiSecret) {
  const serialized = Object.entries(parameters)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  return createHash("sha1").update(`${serialized}${apiSecret}`).digest("hex");
}

function formWithSignature(parameters, apiKey, apiSecret) {
  const form = new FormData();
  form.set("api_key", apiKey);
  for (const [name, value] of Object.entries(parameters)) form.set(name, String(value));
  form.set("signature", signParameters(parameters, apiSecret));
  return form;
}

export function createCloudinaryAvatarStorage({
  cloudName = "",
  apiKey = "",
  apiSecret = "",
  fetchImpl = fetch,
  now = () => Date.now()
} = {}) {
  const configured = Boolean(cloudName && apiKey && apiSecret);
  const root = `${CLOUDINARY_API_ORIGIN}/v1_1/${cloudName}/image`;

  async function request(url, options) {
    try {
      const response = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new AvatarStorageError(`HTTP_${response.status}`);
      return response;
    } catch (error) {
      if (error instanceof AvatarStorageError) throw error;
      throw new AvatarStorageError(safeErrorCode(error?.code || error?.name));
    }
  }

  return Object.freeze({
    configured,
    async upload({ ownerId, buffer, contentType }) {
      if (!configured) throw new AvatarStorageError("NOT_CONFIGURED");
      const owner = String(ownerId || "");
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(owner) || !Buffer.isBuffer(buffer)) {
        throw new AvatarStorageError("INVALID_UPLOAD");
      }
      const publicId = `meetflow/avatars/${owner}/${randomUUID()}`;
      const parameters = { public_id: publicId, timestamp: Math.floor(now() / 1000) };
      const form = formWithSignature(parameters, apiKey, apiSecret);
      form.set("file", new Blob([buffer], { type: contentType }), "profile-avatar");
      const response = await request(`${root}/upload`, { method: "POST", body: form });
      let result;
      try { result = await response.json(); } catch { throw new AvatarStorageError("INVALID_PROVIDER_RESPONSE"); }
      const expectedPrefix = `https://res.cloudinary.com/${cloudName}/image/upload/`;
      if (result?.public_id !== publicId || typeof result?.secure_url !== "string" || !result.secure_url.startsWith(expectedPrefix)) {
        throw new AvatarStorageError("INVALID_PROVIDER_RESPONSE");
      }
      return { provider: "cloudinary", publicId, url: result.secure_url };
    },
    async delete({ publicId }) {
      if (!configured) throw new AvatarStorageError("NOT_CONFIGURED");
      if (typeof publicId !== "string" || !publicId.startsWith("meetflow/avatars/")) {
        throw new AvatarStorageError("INVALID_PUBLIC_ID");
      }
      const parameters = {
        invalidate: "true",
        public_id: publicId,
        timestamp: Math.floor(now() / 1000)
      };
      const form = formWithSignature(parameters, apiKey, apiSecret);
      const response = await request(`${root}/destroy`, { method: "POST", body: form });
      let result;
      try { result = await response.json(); } catch { throw new AvatarStorageError("INVALID_PROVIDER_RESPONSE"); }
      if (!new Set(["ok", "not found"]).has(result?.result)) {
        throw new AvatarStorageError("DELETE_REJECTED");
      }
    }
  });
}
