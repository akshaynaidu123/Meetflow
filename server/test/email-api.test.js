import test from "node:test";
import assert from "node:assert/strict";
import { createResendSender, createSendGridSender } from "../src/email-api.js";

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

test("SendGrid adapter posts multipart text and HTML content to the v3 API and accepts 202", async () => {
  let request;
  const sender = createSendGridSender({
    apiKey: "unit-test-sendgrid-key",
    from: "Meetflow <no-reply@example.test>",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { status: 202 };
    }
  });

  await sender({
    to: "person@example.test",
    subject: "Verification",
    text: "Plain message",
    html: "<p>HTML message</p>"
  });

  assert.equal(request.url, "https://api.sendgrid.com/v3/mail/send");
  assert.equal(request.options.method, "POST");
  assert.equal(request.options.headers.Authorization, "Bearer unit-test-sendgrid-key");
  assert.equal(request.options.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(request.options.body), {
    personalizations: [{ to: [{ email: "person@example.test" }] }],
    from: { email: "no-reply@example.test", name: "Meetflow" },
    subject: "Verification",
    content: [
      { type: "text/plain", value: "Plain message" },
      { type: "text/html", value: "<p>HTML message</p>" }
    ]
  });
  assert.ok(request.options.signal instanceof AbortSignal);
});

test("SendGrid HTTP errors are sanitized across authentication, sender, rate, and service failures", async () => {
  for (const status of [200, 401, 403, 429, 503]) {
    const sender = createSendGridSender({
      apiKey: "unit-test-sendgrid-key",
      from: "sender@example.test",
      fetchImpl: async () => ({
        status,
        async text() { return "unit-test-sendgrid-key code 123456 and reset-token-secret"; }
      })
    });

    await assert.rejects(sender({ to: "person@example.test", subject: "test", text: "test" }), error => {
      assert.equal(error.name, "EmailProviderError");
      assert.equal(error.code, `HTTP_${status}`);
      assert.doesNotMatch(error.message, /unit-test-sendgrid-key|123456|reset-token-secret/);
      return true;
    });
  }
});

test("SendGrid network timeouts return a safe error without message content or credentials", async () => {
  const sender = createSendGridSender({
    apiKey: "unit-test-sendgrid-key",
    from: "sender@example.test",
    fetchImpl: async (_url, options) => {
      assert.ok(options.signal instanceof AbortSignal);
      throw new DOMException("unit-test-sendgrid-key reset-token-secret", "TimeoutError");
    }
  });

  await assert.rejects(sender({ to: "person@example.test", subject: "test", text: "123456" }), error => {
    assert.equal(error.code, "TIMEOUT");
    assert.doesNotMatch(error.message, /unit-test-sendgrid-key|reset-token-secret|123456/);
    return true;
  });

  const unsafeCodeSender = createSendGridSender({
    apiKey: "unit-test-sendgrid-key",
    from: "sender@example.test",
    fetchImpl: async () => {
      throw Object.assign(new Error("private provider details"), { code: "PRIVATE_API_KEY_SECRET" });
    }
  });
  await assert.rejects(unsafeCodeSender({ to: "person@example.test", subject: "test", text: "test" }), error => {
    assert.equal(error.code, "EMAIL_PROVIDER_ERROR");
    assert.doesNotMatch(error.code, /PRIVATE_API_KEY_SECRET/);
    return true;
  });
});

test("SendGrid adapter rejects missing configuration and invalid timeout settings", () => {
  assert.throws(() => createSendGridSender({ apiKey: "", from: "sender@example.test" }), /SENDGRID_API_KEY and SENDGRID_FROM are required/);
  assert.throws(() => createSendGridSender({ apiKey: "unit-test-sendgrid-key", from: "" }), /SENDGRID_API_KEY and SENDGRID_FROM are required/);
  assert.throws(() => createSendGridSender({ apiKey: "unit-test-sendgrid-key", from: "sender@example.test", timeoutMs: 0 }), /timeoutMs/);
});
