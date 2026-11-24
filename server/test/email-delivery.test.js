import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "unit-test-jwt-secret-012345678901234567890123";
process.env.OTP_SECRET = "unit-test-otp-secret-012345678901234567890123";
process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/meetflow-test";
process.env.EMAIL_PROVIDER = "resend";
process.env.RESEND_API_KEY = "unit-test-api-key";
process.env.RESEND_FROM = "Meetflow <no-reply@example.test>";
process.env.EMAIL_TEST_TO = "authorized-test@example.test";

const { sendOtp, sendPasswordReset, sendConfiguredTestEmail, verifyEmailProvider } = await import("../src/delivery.js");

test("OTP, password reset, and explicit test mail use the selected HTTPS provider", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options, payload: JSON.parse(options.body) });
    return { ok: true, status: 200 };
  };
  try {
    assert.deepEqual(await verifyEmailProvider(), { provider: "resend", verified: false });
    assert.equal(requests.length, 0, "configuration check must not contact the provider");

    await sendOtp({ identity: "person@example.test", code: "123456" });
    await sendPasswordReset({ identity: "person@example.test", resetUrl: "https://app.example.test/reset?token=mock" });
    await sendConfiguredTestEmail();

    assert.equal(requests.length, 3);
    assert.ok(requests.every(request => request.url === "https://api.resend.com/emails"));
    assert.equal(requests[0].payload.to[0], "person@example.test");
    assert.match(requests[0].payload.text, /123456/);
    assert.equal(requests[1].payload.to[0], "person@example.test");
    assert.equal(requests[2].payload.to[0], "authorized-test@example.test");
    assert.equal(requests[2].payload.subject, "Meetflow resend verification");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
