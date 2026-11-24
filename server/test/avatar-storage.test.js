import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createCloudinaryAvatarStorage } from "../src/avatar-storage.js";

function expectedSignature(fields, apiSecret) {
  const payload = [...fields.entries()]
    .filter(([name]) => !["file", "api_key", "signature"].includes(name))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  return createHash("sha1").update(`${payload}${apiSecret}`).digest("hex");
}

test("Cloudinary avatar upload uses signed HTTPS multipart and returns only the managed asset reference", async () => {
  let request;
  const storage = createCloudinaryAvatarStorage({
    cloudName: "demo",
    apiKey: "test-api-key",
    apiSecret: "test-api-secret",
    now: () => 1_800_000_000_000,
    fetchImpl: async (url, options) => {
      request = { url, options };
      const form = options.body;
      const publicId = form.get("public_id");
      return {
        ok: true,
        async json() {
          return {
            public_id: publicId,
            secure_url: `https://res.cloudinary.com/demo/image/upload/v123/${publicId}.png`
          };
        }
      };
    }
  });

  const result = await storage.upload({
    ownerId: "user-1",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    contentType: "image/png"
  });
  const form = request.options.body;
  assert.equal(storage.configured, true);
  assert.equal(request.url, "https://api.cloudinary.com/v1_1/demo/image/upload");
  assert.equal(request.options.method, "POST");
  assert.equal(form.get("api_key"), "test-api-key");
  assert.equal(form.get("timestamp"), "1800000000");
  assert.equal(form.get("signature"), expectedSignature(form, "test-api-secret"));
  assert.match(form.get("public_id"), /^meetflow\/avatars\/user-1\//);
  assert.equal(form.get("file").type, "image/png");
  assert.equal(result.provider, "cloudinary");
  assert.equal(result.publicId, form.get("public_id"));
  assert.match(result.url, /^https:\/\/res\.cloudinary\.com\/demo\//);
  assert.equal(request.options.headers, undefined, "FormData must set its own multipart boundary");
});

test("Cloudinary avatar removal signs the user-owned asset ID and requests cache invalidation", async () => {
  let request;
  const storage = createCloudinaryAvatarStorage({
    cloudName: "demo",
    apiKey: "test-api-key",
    apiSecret: "test-api-secret",
    now: () => 1_800_000_000_000,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, async json() { return { result: "ok" }; } };
    }
  });

  await storage.delete({ publicId: "meetflow/avatars/user-1/avatar-id" });
  const form = request.options.body;
  assert.equal(request.url, "https://api.cloudinary.com/v1_1/demo/image/destroy");
  assert.equal(form.get("public_id"), "meetflow/avatars/user-1/avatar-id");
  assert.equal(form.get("invalidate"), "true");
  assert.equal(form.get("signature"), expectedSignature(form, "test-api-secret"));
});

test("Cloudinary adapter sanitizes provider failures and requires complete configuration", async () => {
  const storage = createCloudinaryAvatarStorage({
    cloudName: "demo",
    apiKey: "test-api-key",
    apiSecret: "test-api-secret",
    fetchImpl: async () => ({ ok: false, status: 401, async text() { return "test-api-secret"; } })
  });
  await assert.rejects(storage.delete({ publicId: "meetflow/avatars/user-1/avatar" }), error => {
    assert.equal(error.name, "AvatarStorageError");
    assert.equal(error.code, "HTTP_401");
    assert.doesNotMatch(error.message, /test-api-secret/);
    return true;
  });

  const disabled = createCloudinaryAvatarStorage();
  assert.equal(disabled.configured, false);
  await assert.rejects(disabled.upload({ ownerId: "user-1", buffer: Buffer.from("x"), contentType: "image/png" }), error => error.code === "NOT_CONFIGURED");
});
