import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "unit-test-jwt-secret-012345678901234567890123";
process.env.OTP_SECRET = "unit-test-otp-secret-012345678901234567890123";
process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/meetflow-test";
process.env.EMAIL_PROVIDER = "sendgrid";
process.env.SENDGRID_API_KEY = "unit-test-sendgrid-key";
process.env.SENDGRID_FROM = "Meetflow <no-reply@example.test>";
process.env.EMAIL_TEST_TO = "authorized-test@example.test";

const { sendOtp, sendPasswordReset, sendConfiguredTestEmail, verifyEmailProvider } = await import("../src/delivery.js");
const { createAuthRouter } = await import("../src/auth.js");
const { hashResetToken } = await import("../src/security.js");

test("SendGrid is selected for OTP, reset, and explicitly authorized test mail", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options, payload: JSON.parse(options.body) });
    return { status: 202 };
  };

  try {
    assert.deepEqual(await verifyEmailProvider(), { provider: "sendgrid", verified: false });
    assert.equal(requests.length, 0, "configuration check must not contact the provider");

    await sendOtp({ identity: "person@example.test", code: "123456" });
    await sendPasswordReset({ identity: "person@example.test", resetUrl: "https://app.example.test/reset-password#token=mock-reset-token" });
    await sendConfiguredTestEmail();

    assert.equal(requests.length, 3);
    assert.ok(requests.every(request => request.url === "https://api.sendgrid.com/v3/mail/send"));
    assert.ok(requests.every(request => request.options.headers.Authorization === "Bearer unit-test-sendgrid-key"));

    const otp = requests[0].payload;
    assert.equal(otp.personalizations[0].to[0].email, "person@example.test");
    assert.match(otp.content.find(part => part.type === "text/plain").value, /123456/);
    assert.match(otp.content.find(part => part.type === "text/html").value, /123456/);

    const reset = requests[1].payload;
    assert.equal(reset.personalizations[0].to[0].email, "person@example.test");
    assert.match(reset.content.find(part => part.type === "text/plain").value, /mock-reset-token/);
    assert.match(reset.content.find(part => part.type === "text/html").value, /mock-reset-token/);

    assert.equal(requests[2].payload.personalizations[0].to[0].email, "authorized-test@example.test");
    assert.equal(requests[2].payload.subject, "Meetflow sendgrid verification");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("SendGrid provider failures propagate only sanitized errors", async () => {
  const originalFetch = globalThis.fetch;
  let logged = "";
  const originalConsoleError = console.error;
  globalThis.fetch = async () => ({
    status: 403,
    async text() { return "unit-test-sendgrid-key OTP=123456 reset-token-secret"; }
  });
  console.error = (...values) => { logged += values.join(" "); };
  try {
    await assert.rejects(sendOtp({ identity: "person@example.test", code: "123456" }), error => {
      assert.equal(error.name, "EmailProviderError");
      assert.equal(error.code, "HTTP_403");
      assert.doesNotMatch(error.message, /unit-test-sendgrid-key|123456|reset-token-secret/);
      return true;
    });
    assert.equal(logged, "");
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
  }
});

test("registration OTP, login OTP, and password-reset routes deliver through mocked SendGrid without leaking codes or tokens", async t => {
  const express = (await import("express")).default;
  const { createServer } = await import("node:http");
  const users = [{
    _id: "known-user",
    email: "known@example.test",
    displayName: "Known User",
    verifiedAt: new Date()
  }];
  const challenges = new Map();
  let nextChallengeId = 0;
  let savedReset;
  const UserModel = {
    async findOne(query) { return users.find(user => user.email === query.email) || null; },
    async create(data) {
      const user = { _id: `new-user-${users.length}`, ...data };
      users.push(user);
      return user;
    },
    async findOneAndUpdate(query, update) {
      const user = users.find(item => item.email === query.email);
      if (!user) return null;
      Object.assign(user, update.$set);
      return user;
    }
  };
  const OtpModel = {
    async findOne(query) { return challenges.get(`${query.identity}:${query.intent}`) || null; },
    async findOneAndUpdate(query, update) {
      const key = `${query.identity}:${query.intent}`;
      if (update.$inc) {
        const challenge = challenges.get(key);
        if (!challenge || challenge.sentAt <= query.sentAt.$gt || challenge.attempts >= query.attempts.$lt) return null;
        challenge.attempts += update.$inc.attempts;
        return challenge;
      }
      const challenge = { _id: `challenge-${++nextChallengeId}`, identity: query.identity, intent: query.intent, ...update.$set };
      challenges.set(key, challenge);
      return challenge;
    },
    async findOneAndDelete(query) {
      for (const [key, challenge] of challenges) {
        if (challenge._id === query._id && challenge.codeHash === query.codeHash && challenge.attempts === query.attempts) {
          challenges.delete(key);
          return challenge;
        }
      }
      return null;
    },
    async deleteOne(query) { challenges.delete(`${query.identity}:${query.intent}`); }
  };
  const ResetModel = {
    async findOneAndUpdate(query, update) { savedReset = { identity: query.identity, ...update.$set }; return savedReset; },
    async findOneAndDelete(query) {
      if (savedReset?.tokenHash === query.tokenHash && savedReset.expiresAt > query.expiresAt.$gt) {
        const result = savedReset;
        savedReset = null;
        return result;
      }
      return null;
    },
    async deleteOne() { savedReset = null; }
  };
  const app = express();
  app.use(express.json());
  app.use(createAuthRouter({ UserModel, OtpModel, ResetModel }));
  const server = createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  const providerRequests = [];
  globalThis.fetch = async (url, options) => {
    providerRequests.push({ url, payload: JSON.parse(options.body) });
    return { status: 202 };
  };
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const postJson = (path, body) => originalFetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });

  try {
    const registration = await postJson("/request-otp", {
      intent: "register",
      identifier: "new@example.test",
      displayName: "New User",
      termsAccepted: true
    });
    const registrationBody = await registration.json();
    assert.equal(registration.status, 200);
    assert.doesNotMatch(JSON.stringify(registrationBody), /\b\d{6}\b/);
    const registrationChallenge = challenges.get("new@example.test:register");
    assert.ok(registrationChallenge.codeHash);
    assert.equal("code" in registrationChallenge, false);
    const registrationCode = providerRequests[0].payload.content[0].value.match(/verification code is (\d{6})/)?.[1];
    assert.ok(registrationCode);

    const verifiedRegistration = await postJson("/verify-otp", {
      intent: "register", identifier: "new@example.test", code: registrationCode
    });
    const registeredBody = await verifiedRegistration.json();
    assert.equal(verifiedRegistration.status, 200);
    assert.equal(registeredBody.user.email, "new@example.test");
    assert.equal("passwordHash" in registeredBody.user, false);
    assert.equal(challenges.has("new@example.test:register"), false);

    const login = await postJson("/request-otp", {
      intent: "login",
      identifier: "known@example.test"
    });
    assert.equal(login.status, 200);
    assert.doesNotMatch(await login.clone().text(), /\b\d{6}\b/);
    const loginCode = providerRequests[1].payload.content[0].value.match(/verification code is (\d{6})/)?.[1];
    assert.ok(loginCode);
    const loggedIn = await postJson("/verify-otp", {
      intent: "login", identifier: "known@example.test", code: loginCode
    });
    assert.equal(loggedIn.status, 200);
    assert.equal((await loggedIn.json()).user.email, "known@example.test");

    const reset = await postJson("/password/reset-request", { identifier: "known@example.test" });
    const resetBody = await reset.json();
    assert.equal(reset.status, 200);
    assert.doesNotMatch(JSON.stringify(resetBody), /reset-token|known@example\.test/);
    assert.ok(savedReset.tokenHash);
    assert.equal("token" in savedReset, false);
    const resetToken = providerRequests[2].payload.content.find(part => part.type === "text/plain").value.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(resetToken);
    assert.equal(savedReset.tokenHash, hashResetToken(resetToken));
    const resetPassword = await postJson("/password/reset", { token: resetToken, password: "replacement-password-123" });
    assert.equal(resetPassword.status, 200);
    assert.equal((await resetPassword.json()).user.email, "known@example.test");
    assert.equal(savedReset, null);

    assert.equal(providerRequests.length, 3);
    assert.ok(providerRequests.every(request => request.url === "https://api.sendgrid.com/v3/mail/send"));
    assert.deepEqual(providerRequests.map(request => request.payload.personalizations[0].to[0].email), [
      "new@example.test",
      "known@example.test",
      "known@example.test"
    ]);
    assert.match(providerRequests[0].payload.content[0].value, /verification code is \d{6}/);
    assert.match(providerRequests[2].payload.content[0].value, /reset-password#token=/);

    let logged = "";
    console.error = (...values) => { logged += values.join(" "); };
    globalThis.fetch = async () => ({
      status: 401,
      async text() { return "unit-test-sendgrid-key OTP=123456 reset-token-secret"; }
    });
    const failedDelivery = await postJson("/request-otp", {
      intent: "register",
      identifier: "failure@example.test",
      displayName: "Failure Test",
      termsAccepted: true
    });
    const failedBody = await failedDelivery.json();
    assert.equal(failedDelivery.status, 502);
    assert.match(failedBody.detail, /Could not send the verification code/);
    assert.doesNotMatch(JSON.stringify(failedBody), /unit-test-sendgrid-key|123456|reset-token-secret/);
    assert.doesNotMatch(logged, /unit-test-sendgrid-key|123456|reset-token-secret/);
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
  }
});
