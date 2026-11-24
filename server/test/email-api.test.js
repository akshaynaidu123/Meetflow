import test from "node:test";
import assert from "node:assert/strict";
import { createResendSender } from "../src/email-api.js";

test("Resend adapter uses HTTPS API authentication and sends the requested message", async () => {
  let request;
  const sender = createResendSender({
    apiKey: "unit-test-api-key",
    from: "Meetflow <no-reply@example.test>",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200 };
    }
  });

  await sender({
    to: "person@example.test",
    subject: "Verification",
    text: "Plain message",
    html: "<p>HTML message</p>"
  });

  assert.equal(request.url, "https://api.resend.com/emails");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.Authorization, "Bearer unit-test-api-key");
  assert.equal(request.options.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(request.options.body), {
    from: "Meetflow <no-reply@example.test>",
    to: ["person@example.test"],
    subject: "Verification",
    text: "Plain message",
    html: "<p>HTML message</p>"
  });
  assert.ok(request.options.signal instanceof AbortSignal);
});

test("Resend adapter rejects missing configuration before making a request", () => {
  assert.throws(() => createResendSender({ apiKey: "", from: "sender@example.test" }), /required/);
  assert.throws(() => createResendSender({ apiKey: "unit-test-api-key", from: "sender@example.test", timeoutMs: 0 }), /timeoutMs/);
});

test("Resend provider failures are sanitized and do not expose response contents", async () => {
  const sender = createResendSender({
    apiKey: "unit-test-api-key",
    from: "sender@example.test",
    fetchImpl: async () => ({
      ok: false,
      status: 401,
      async text() { return "unit-test-api-key person@example.test"; }
    })
  });

  await assert.rejects(sender({ to: "person@example.test", subject: "test", text: "test" }), error => {
    assert.equal(error.name, "EmailProviderError");
    assert.equal(error.code, "HTTP_401");
    assert.doesNotMatch(error.message, /unit-test-api-key|person@example\.test/);
    return true;
  });
});

test("Resend network errors are reduced to a safe error code", async () => {
  const sender = createResendSender({
    apiKey: "unit-test-api-key",
    from: "sender@example.test",
    fetchImpl: async () => {
      const error = new Error("unit-test-api-key and message content must not be copied");
      error.code = "ECONNRESET";
      throw error;
    }
  });

  await assert.rejects(sender({ to: "person@example.test", subject: "test", text: "test" }), error => {
    assert.equal(error.code, "ECONNRESET");
    assert.doesNotMatch(error.message, /unit-test-api-key|message content/);
    return true;
  });
});
