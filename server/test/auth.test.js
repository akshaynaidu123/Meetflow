import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.CLIENT_ORIGIN = "http://127.0.0.1:5173";
process.env.CLIENT_ORIGINS = "https://preview.example.test";
process.env.JWT_SECRET = "test-session-secret-012345678901234567890123";
process.env.OTP_SECRET = "test-otp-secret-01234567890123456789012345";
process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/meetflow-test";
process.env.GOOGLE_CLIENT_ID = "test-google-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-google-client-secret";
process.env.GOOGLE_REDIRECT_URI = "http://127.0.0.1:8000/api/auth/google/callback";

const [{ createAuthRouter, googleAuthorizationOptions, isGoogleCallbackMethodAllowed }, security, { config }] = await Promise.all([
  import("../src/auth.js"),
  import("../src/security.js"),
  import("../src/config.js")
]);

function makeModels() {
  const users = [];
  const challenges = new Map();
  const resets = new Map();
  let nextId = 0;
  const UserModel = {
    async findOne(query) {
      const matches = (user, condition) => Object.entries(condition).every(([key, value]) => user[key] === value);
      if (query.$or) return users.find(user => query.$or.some(condition => matches(user, condition))) || null;
      return users.find(user => matches(user, query)) || null;
    },
    async create(data) {
      const user = { _id: `user-${users.length + 1}`, ...data };
      users.push(user);
      return user;
    },
    async findOneAndUpdate(query, update) {
      const user = users.find(item => Object.entries(query).every(([key, value]) => item[key] === value));
      if (!user) return null;
      Object.assign(user, update.$set);
      return user;
    }
  };
  const OtpModel = {
    async findOne(query) {
      return challenges.get(`${query.identity}:${query.intent}`) || null;
    },
    async findOneAndUpdate(query, update) {
      const key = `${query.identity}:${query.intent}`;
      const previous = challenges.get(key);
      if (query.sentAt?.$gt && previous?.sentAt <= query.sentAt.$gt) return null;
      if (query.attempts?.$lt !== undefined && (previous?.attempts || 0) >= query.attempts.$lt) return null;
      const challenge = {
        ...previous,
        _id: previous?._id || `challenge-${++nextId}`,
        identity: query.identity,
        intent: query.intent,
        ...update.$set
      };
      if (update.$inc) {
        for (const [field, amount] of Object.entries(update.$inc)) {
          challenge[field] = (previous?.[field] || 0) + amount;
        }
      }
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
    async deleteOne(query) {
      const key = `${query.identity}:${query.intent}`;
      const challenge = challenges.get(key);
      if (challenge?.codeHash === query.codeHash) challenges.delete(key);
    }
  };
  const ResetModel = {
    async findOneAndUpdate(query, update) {
      const record = { identity: query.identity, ...update.$set };
      resets.set(query.identity, record);
      return record;
    },
    async findOneAndDelete(query) {
      for (const [identity, reset] of resets) {
        if (reset.tokenHash === query.tokenHash && reset.expiresAt > query.expiresAt.$gt) {
          resets.delete(identity);
          return reset;
        }
      }
      return null;
    },
    async deleteOne(query) {
      if (resets.get(query.identity)?.tokenHash === query.tokenHash) resets.delete(query.identity);
    }
  };
  return { UserModel, OtpModel, ResetModel, users, challenges, resets };
}

async function openHarness(deliverOtp, deliverPasswordReset, oauthClient) {
  const { createServer } = await import("node:http");
  const express = (await import("express")).default;
  const models = makeModels();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.cookies = Object.fromEntries(String(req.headers.cookie || "").split(";").flatMap(part => {
      const separator = part.indexOf("=");
      if (separator < 0) return [];
      try {
        return [[part.slice(0, separator).trim(), decodeURIComponent(part.slice(separator + 1).trim())]];
      } catch {
        return [];
      }
    }));
    next();
  });
  app.use(createAuthRouter({ ...models, deliverOtp, deliverPasswordReset, oauthClient }));
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { ...models, server, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function closeHarness(harness) {
  await new Promise((resolve, reject) => harness.server.close(error => error ? reject(error) : resolve()));
}

async function post(baseUrl, route, body) {
  if (route === "/request-otp" && body?.intent === "register" && !Object.hasOwn(body, "termsAccepted")) {
    body = { ...body, termsAccepted: true };
  }
  return fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

function makeGoogleOAuthClient(profile) {
  let state;
  return {
    get issuedState() { return state; },
    generateAuthUrl(options) {
      state = options.state;
      return `https://accounts.google.com/o/oauth2/v2/auth?state=${encodeURIComponent(state)}`;
    },
    async getToken(code) {
      assert.equal(code, "mock-google-code");
      return { tokens: { id_token: "mock-google-id-token" } };
    },
    async verifyIdToken({ idToken }) {
      assert.equal(idToken, "mock-google-id-token");
      return { getPayload: () => profile };
    }
  };
}

async function completeGoogleCallback(harness, oauthClient, returnOrigin, method = "GET") {
  const startUrl = new URL(`${harness.baseUrl}/google`);
  if (returnOrigin) startUrl.searchParams.set("return_origin", returnOrigin);
  const started = await fetch(startUrl, { redirect: "manual" });
  assert.equal(started.status, 302);
  assert.equal(new URL(started.headers.get("location")).searchParams.get("state"), oauthClient.issuedState);
  const cookies = started.headers.getSetCookie().filter(cookie => cookie.startsWith("meetflow_oauth_state=") || cookie.startsWith("meetflow_oauth_origin="));
  assert.ok(cookies.some(cookie => cookie.startsWith("meetflow_oauth_state=")));
  const callbackUrl = new URL(`${harness.baseUrl}/google/callback`);
  const callbackOptions = {
    method,
    headers: { cookie: cookies.map(cookie => cookie.split(";", 1)[0]).join("; ") },
    redirect: "manual"
  };
  if (method === "POST") {
    callbackOptions.headers["content-type"] = "application/x-www-form-urlencoded";
    callbackOptions.body = new URLSearchParams({ state: oauthClient.issuedState, code: "mock-google-code" });
  } else {
    callbackUrl.searchParams.set("state", oauthClient.issuedState);
    callbackUrl.searchParams.set("code", "mock-google-code");
  }
  const callback = await fetch(callbackUrl, callbackOptions);
  return callback;
}

test("Google OAuth uses a form POST callback in production and keeps local development on query callbacks", () => {
  const production = googleAuthorizationOptions("production-state", "production");
  assert.equal(production.response_mode, "form_post");
  assert.equal(production.state, "production-state");
  assert.equal("response_mode" in googleAuthorizationOptions("local-state", "development"), false);
  assert.equal(isGoogleCallbackMethodAllowed("GET", "production"), false);
  assert.equal(isGoogleCallbackMethodAllowed("POST", "production"), true);
  assert.equal(isGoogleCallbackMethodAllowed("GET", "development"), true);
});

test("normalizes email addresses", () => {
  assert.equal(security.normalizeEmail("  NAVYA@Example.com "), "navya@example.com");
  assert.throws(() => security.normalizeEmail("not-an-email"), /valid email address/);
});

test("Google OAuth returns to an explicitly allowed Preview origin", async t => {
  const profile = {
    sub: "google-preview-user",
    email: "google.preview@example.com",
    email_verified: true,
    name: "Google Preview User"
  };
  const oauthClient = makeGoogleOAuthClient(profile);
  const harness = await openHarness(undefined, undefined, oauthClient);
  t.after(() => closeHarness(harness));

  const callback = await completeGoogleCallback(harness, oauthClient, "https://preview.example.test");
  assert.equal(callback.status, 302);
  assert.equal(new URL(callback.headers.get("location")).origin, "https://preview.example.test");
});

test("Google OAuth ignores an unapproved return origin", async t => {
  const profile = {
    sub: "google-untrusted-origin-user",
    email: "google.untrusted@example.com",
    email_verified: true,
    name: "Google User"
  };
  const oauthClient = makeGoogleOAuthClient(profile);
  const harness = await openHarness(undefined, undefined, oauthClient);
  t.after(() => closeHarness(harness));

  const callback = await completeGoogleCallback(harness, oauthClient, "https://attacker.example");
  assert.equal(callback.status, 302);
  assert.equal(new URL(callback.headers.get("location")).origin, config.clientOrigin);
});

test("session identity endpoint is not cacheable", async t => {
  const harness = await openHarness();
  t.after(() => closeHarness(harness));

  const response = await fetch(`${harness.baseUrl}/me`);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("session tokens reject invalid signatures and expire", () => {
  const now = 1_800_000_000_000;
  const token = security.createSessionToken("user-1", process.env.JWT_SECRET, now);
  assert.equal(security.verifySessionToken(token, process.env.JWT_SECRET, now)?.sub, "user-1");
  assert.equal(security.verifySessionToken(token, "a-different-secret-which-is-long-enough", now), null);
  assert.equal(security.verifySessionToken(token, process.env.JWT_SECRET, now + 8 * 24 * 60 * 60 * 1000), null);
});

test("logout expires the HttpOnly session cookie", async t => {
  const harness = await openHarness();
  t.after(() => closeHarness(harness));

  const response = await fetch(`${harness.baseUrl}/logout`, {
    method: "POST",
    headers: { cookie: "meetflow_session=expired-session-value" }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  const clearedCookie = response.headers.getSetCookie().find(cookie => cookie.startsWith("meetflow_session="));
  assert.ok(clearedCookie);
  assert.match(clearedCookie, /HttpOnly/i);
  assert.match(clearedCookie, /SameSite=Lax/i);
  assert.match(clearedCookie, /Expires=/i);
});

test("Google OAuth creates a first-time account and issues the normal Meetflow session", async t => {
  const profile = {
    sub: "google-new-user",
    email: "google.new@example.com",
    email_verified: true,
    name: "Google New User"
  };
  const oauthClient = makeGoogleOAuthClient(profile);
  const harness = await openHarness(undefined, undefined, oauthClient);
  t.after(() => closeHarness(harness));

  const callback = await completeGoogleCallback(harness, oauthClient);
  assert.equal(callback.status, 302);
  const welcomeUrl = new URL(callback.headers.get("location"));
  assert.equal(welcomeUrl.pathname, "/welcome");
  assert.equal(welcomeUrl.origin, config.clientOrigin);
  assert.equal(harness.users.length, 1);
  assert.equal(harness.users[0].email, profile.email);
  assert.equal(harness.users[0].googleId, profile.sub);
  const sessionCookie = callback.headers.getSetCookie().find(cookie => cookie.startsWith("meetflow_session="));
  assert.match(sessionCookie, /HttpOnly/i);
  assert.match(sessionCookie, config.nodeEnv === "production" ? /SameSite=None/i : /SameSite=Lax/i);
  const token = sessionCookie.match(/meetflow_session=([^;]+)/)?.[1];
  assert.equal(security.verifySessionToken(token, process.env.JWT_SECRET)?.sub, harness.users[0]._id);
});

test("Google OAuth logs into an existing Google account without creating a duplicate", async t => {
  const profile = {
    sub: "google-existing-user",
    email: "google.existing@example.com",
    email_verified: true,
    name: "Google Existing User"
  };
  const oauthClient = makeGoogleOAuthClient(profile);
  const harness = await openHarness(undefined, undefined, oauthClient);
  t.after(() => closeHarness(harness));
  const existing = await harness.UserModel.create({
    displayName: profile.name,
    email: profile.email,
    googleId: profile.sub,
    verifiedAt: new Date()
  });

  const callback = await completeGoogleCallback(harness, oauthClient);
  assert.equal(callback.status, 302);
  const destination = new URL(callback.headers.get("location"));
  assert.equal(destination.pathname, "/welcome");
  assert.equal(destination.searchParams.get("returning"), "1");
  assert.equal(destination.searchParams.get("next"), "/meetings");
  assert.equal(harness.users.length, 1);
  const sessionCookie = callback.headers.getSetCookie().find(cookie => cookie.startsWith("meetflow_session="));
  assert.match(sessionCookie, config.nodeEnv === "production" ? /SameSite=None/i : /SameSite=Lax/i);
  const token = sessionCookie?.match(/meetflow_session=([^;]+)/)?.[1];
  assert.equal(security.verifySessionToken(token, process.env.JWT_SECRET)?.sub, existing._id);
});

test("Google OAuth form POST callback completes without redirecting code or state back to the browser URL", async t => {
  const profile = {
    sub: "google-form-post-user",
    email: "google.formpost@example.com",
    email_verified: true,
    name: "Google Form Post User"
  };
  const oauthClient = makeGoogleOAuthClient(profile);
  const harness = await openHarness(undefined, undefined, oauthClient);
  t.after(() => closeHarness(harness));

  const callback = await completeGoogleCallback(harness, oauthClient, undefined, "POST");
  assert.equal(callback.status, 302);
  const destination = new URL(callback.headers.get("location"));
  assert.equal(destination.origin, config.clientOrigin);
  assert.equal(destination.pathname, "/welcome");
  assert.equal(destination.searchParams.has("code"), false);
  assert.equal(destination.searchParams.has("state"), false);
  assert.ok(callback.headers.getSetCookie().some(cookie => cookie.startsWith("meetflow_session=")));
});

test("registration sends an OTP without exposing it and verifies before creating an account", async t => {
  let sent;
  const harness = await openHarness(async details => { sent = details; });
  t.after(() => closeHarness(harness));

  const request = await post(harness.baseUrl, "/request-otp", {
    intent: "register", identifier: "Alex@Example.com", displayName: "Alex"
  });
  assert.equal(request.status, 200);
  const requestBody = await request.json();
  assert.equal("code" in requestBody, false);
  assert.equal(sent.identity, "alex@example.com");
  assert.equal(harness.users.length, 0);
  const challenge = harness.challenges.get("alex@example.com:register");
  assert.ok(challenge.expiresAt.getTime() - challenge.sentAt.getTime() <= 5 * 60 * 1000);

  const wrongCode = sent.code === "000000" ? "000001" : "000000";
  const incorrect = await post(harness.baseUrl, "/verify-otp", {
    intent: "register", identifier: "alex@example.com", code: wrongCode
  });
  assert.equal(incorrect.status, 400);
  assert.match((await incorrect.json()).detail, /incorrect/);
  assert.equal(harness.users.length, 0);

  const verified = await post(harness.baseUrl, "/verify-otp", {
    intent: "register", identifier: "alex@example.com", code: sent.code
  });
  assert.equal(verified.status, 200);
  assert.match(verified.headers.get("set-cookie"), /HttpOnly/i);
  assert.equal((await verified.json()).user.displayName, "Alex");
  assert.equal(harness.users.length, 1);
  assert.equal(harness.users[0].email, "alex@example.com");
  assert.ok(harness.users[0].termsAcceptedAt instanceof Date);
});

test("new registration rejects an unchecked terms acceptance before requesting OTP", async t => {
  let deliveryCalled = false;
  const harness = await openHarness(async () => { deliveryCalled = true; });
  t.after(() => closeHarness(harness));

  const response = await post(harness.baseUrl, "/request-otp", {
    intent: "register", identifier: "consent@example.com", displayName: "Consent", termsAccepted: false
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).detail, /Accept the Terms/);
  assert.equal(deliveryCalled, false);
  assert.equal(harness.challenges.size, 0);
  assert.equal(harness.users.length, 0);
});

test("expired OTPs are rejected and duplicate registration does not send another code", async t => {
  let deliveryCount = 0;
  const harness = await openHarness(async () => { deliveryCount++; });
  t.after(() => closeHarness(harness));

  await harness.UserModel.create({ displayName: "Alex", email: "alex@example.com", verifiedAt: new Date() });
  const duplicate = await post(harness.baseUrl, "/request-otp", {
    intent: "register", identifier: "alex@example.com", displayName: "Alex"
  });
  assert.equal(duplicate.status, 409);
  assert.equal(deliveryCount, 0);

  await harness.UserModel.findOneAndUpdate({ email: "alex@example.com" }, { $set: { email: "other@example.com" } });
  const request = await post(harness.baseUrl, "/request-otp", {
    intent: "register", identifier: "alex@example.com", displayName: "Alex"
  });
  assert.equal(request.status, 200);
  const challenge = harness.challenges.get("alex@example.com:register");
  challenge.sentAt = new Date(Date.now() - 5 * 60 * 1000 - 1000);
  const expired = await post(harness.baseUrl, "/verify-otp", {
    intent: "register", identifier: "alex@example.com", code: "123456"
  });
  assert.equal(expired.status, 400);
  assert.match((await expired.json()).detail, /expired|no longer valid/i);
  assert.equal(harness.users.length, 1);
});

test("OTP attempts are capped and provider failures are explicit", async t => {
  let sent;
  const harness = await openHarness(async details => { sent = details; });
  t.after(() => closeHarness(harness));
  await harness.UserModel.create({ _id: "existing", displayName: "Sam", email: "sam@example.com", verifiedAt: new Date() });

  const requested = await post(harness.baseUrl, "/request-otp", {
    intent: "login", identifier: "sam@example.com"
  });
  assert.equal(requested.status, 200);
  const wrongCode = sent.code === "111111" ? "222222" : "111111";
  for (let attempt = 0; attempt < 5; attempt++) {
    const response = await post(harness.baseUrl, "/verify-otp", {
      intent: "login", identifier: "sam@example.com", code: wrongCode
    });
    assert.equal(response.status, 400);
  }
  const locked = await post(harness.baseUrl, "/verify-otp", {
    intent: "login", identifier: "sam@example.com", code: sent.code
  });
  assert.match((await locked.json()).detail, /expired|no longer valid/);

  const unavailable = await openHarness(async () => { throw new Error("SMTP server details must not be sent to the browser."); });
  t.after(() => closeHarness(unavailable));
  const failedDelivery = await post(unavailable.baseUrl, "/request-otp", {
    intent: "register", identifier: "sam@example.com", displayName: "Sam"
  });
  assert.equal(failedDelivery.status, 502);
  const failureBody = await failedDelivery.json();
  assert.match(failureBody.detail, /provider settings/);
  assert.doesNotMatch(failureBody.detail, /SMTP server details/);
  assert.equal(unavailable.challenges.size, 0);
});

test("email OTPs can be used to register and sign in", async t => {
  let sent;
  const harness = await openHarness(async details => { sent = details; });
  t.after(() => closeHarness(harness));

  const registration = await post(harness.baseUrl, "/request-otp", {
    intent: "register", identifier: "Jordan@Example.com", displayName: "Jordan"
  });
  assert.equal(registration.status, 200);
  const registered = await post(harness.baseUrl, "/verify-otp", {
    intent: "register", identifier: "jordan@example.com", code: sent.code
  });
  assert.equal(registered.status, 200);
  assert.equal((await registered.json()).user.email, "jordan@example.com");

  const login = await post(harness.baseUrl, "/request-otp", {
    intent: "login", identifier: "jordan@example.com"
  });
  assert.equal(login.status, 200);
  for (let attempt = 0; attempt < 4; attempt++) {
    harness.challenges.get("jordan@example.com:login").sentAt = new Date(Date.now() - 31_000);
    const resend = await post(harness.baseUrl, "/request-otp", {
      intent: "login", identifier: "jordan@example.com"
    });
    assert.equal(resend.status, 200);
  }
  harness.challenges.get("jordan@example.com:login").sentAt = new Date(Date.now() - 31_000);
  const rateLimited = await post(harness.baseUrl, "/request-otp", {
    intent: "login", identifier: "jordan@example.com"
  });
  assert.equal(rateLimited.status, 429);

  const authenticated = await post(harness.baseUrl, "/verify-otp", {
    intent: "login", identifier: "jordan@example.com", code: sent.code
  });
  assert.equal(authenticated.status, 200);
  assert.equal((await authenticated.json()).user.displayName, "Jordan");
});

test("password accounts verify email, authenticate, and reset passwords", async t => {
  let sent;
  let resetEmail;
  const harness = await openHarness(async details => { sent = details; }, async details => { resetEmail = details; });
  t.after(() => closeHarness(harness));
  const originalPassword = "flow1234";

  const weakRegistration = await post(harness.baseUrl, "/request-otp", {
    intent: "register", identifier: "Taylor@Example.com", displayName: "Taylor", password: "short7!"
  });
  assert.equal(weakRegistration.status, 400);
  assert.match((await weakRegistration.json()).detail, /8 and 128/);

  const registration = await post(harness.baseUrl, "/request-otp", {
    intent: "register", identifier: "Taylor@Example.com", displayName: "Taylor", password: originalPassword
  });
  assert.equal(registration.status, 200);
  const registered = await post(harness.baseUrl, "/verify-otp", {
    intent: "register", identifier: "taylor@example.com", code: sent.code
  });
  assert.equal(registered.status, 200);
  assert.notEqual(harness.users[0].passwordHash, originalPassword);
  assert.match(harness.users[0].passwordHash, /^scrypt\$/);

  const login = await post(harness.baseUrl, "/password/login", {
    identifier: "taylor@example.com", password: originalPassword, remember: false
  });
  assert.equal(login.status, 200);
  assert.match(login.headers.get("set-cookie"), /HttpOnly/i);
  const incorrect = await post(harness.baseUrl, "/password/login", {
    identifier: "taylor@example.com", password: "a different password"
  });
  assert.equal(incorrect.status, 401);

  const resetRequested = await post(harness.baseUrl, "/password/reset-request", { identifier: "taylor@example.com" });
  assert.equal(resetRequested.status, 200);
  const resetUrl = new URL(resetEmail.resetUrl);
  assert.equal(resetUrl.searchParams.has("token"), false);
  const token = new URLSearchParams(resetUrl.hash.slice(1)).get("token");
  assert.ok(token);
  const weakReset = await post(harness.baseUrl, "/password/reset", { token, password: "short7!" });
  assert.equal(weakReset.status, 400);
  assert.match((await weakReset.json()).detail, /8 and 128/);
  const changed = await post(harness.baseUrl, "/password/reset", { token, password: "fresh123" });
  assert.equal(changed.status, 200);
  assert.match(changed.headers.get("set-cookie"), /HttpOnly/i);
  const replay = await post(harness.baseUrl, "/password/reset", { token, password: "third strong password" });
  assert.equal(replay.status, 400);
  const newLogin = await post(harness.baseUrl, "/password/login", {
    identifier: "taylor@example.com", password: "fresh123"
  });
  assert.equal(newLogin.status, 200);
});

test("expired password-reset tokens cannot change an account password", async t => {
  let resetEmail;
  const harness = await openHarness(undefined, async details => { resetEmail = details; });
  t.after(() => closeHarness(harness));
  const originalHash = await security.hashPassword("original123");
  const user = await harness.UserModel.create({
    displayName: "Reset Member",
    email: "reset.member@example.com",
    passwordHash: originalHash,
    verifiedAt: new Date()
  });

  const requested = await post(harness.baseUrl, "/password/reset-request", { identifier: user.email });
  assert.equal(requested.status, 200);
  const resetUrl = new URL(resetEmail.resetUrl);
  const token = new URLSearchParams(resetUrl.hash.slice(1)).get("token");
  assert.ok(token);
  harness.resets.get(user.email).expiresAt = new Date(Date.now() - 1000);

  const expired = await post(harness.baseUrl, "/password/reset", { token, password: "newpassword123" });
  assert.equal(expired.status, 400);
  assert.equal(harness.users[0].passwordHash, originalHash);
});

test("a Google-only account cannot password-login without creating or assigning a password", async t => {
  const harness = await openHarness();
  t.after(() => closeHarness(harness));
  const account = await harness.UserModel.create({
    displayName: "Google Member", email: "google.member@example.com", googleId: "google-member-id", verifiedAt: new Date()
  });

  const response = await post(harness.baseUrl, "/password/login", {
    identifier: account.email, password: "unknown-password"
  });
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(harness.users.length, 1);
  assert.equal(harness.users[0].googleId, "google-member-id");
  assert.equal(harness.users[0].passwordHash, undefined);
});

test("an unverified password account cannot create a login session", async t => {
  const harness = await openHarness();
  t.after(() => closeHarness(harness));
  const passwordHash = await security.hashPassword("unverified-password");
  const account = await harness.UserModel.create({
    displayName: "Unverified Member", email: "unverified@example.com", passwordHash
  });

  const response = await post(harness.baseUrl, "/password/login", {
    identifier: account.email, password: "unverified-password"
  });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(harness.users[0].googleId, undefined);
});

test("password-reset requests do not reveal account existence when delivery fails", async t => {
  const harness = await openHarness(undefined, async () => { throw new Error("mail provider internal details"); });
  t.after(() => closeHarness(harness));
  await harness.UserModel.create({
    displayName: "Reset Member", email: "reset.member@example.com", googleId: "reset-google-id", verifiedAt: new Date()
  });

  const known = await post(harness.baseUrl, "/password/reset-request", { identifier: "reset.member@example.com" });
  const unknown = await post(harness.baseUrl, "/password/reset-request", { identifier: "unknown.member@example.com" });
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(await known.json(), await unknown.json());
  assert.equal(harness.resets.size, 0);
});

test("password hashing rejects weak passwords and verifies stored hashes", async () => {
  const encoded = await security.hashPassword("a sufficiently long password");
  assert.equal(await security.verifyPassword("a sufficiently long password", encoded), true);
  assert.equal(await security.verifyPassword("incorrect password", encoded), false);
  assert.equal(await security.verifyPassword("a password", encoded), false);
});

test("SMS verification requests are rejected", async t => {
  let deliveryCalled = false;
  const harness = await openHarness(async () => { deliveryCalled = true; });
  t.after(() => closeHarness(harness));

  const request = await post(harness.baseUrl, "/request-otp", {
    intent: "register", channel: "sms", identifier: "+14155552671", displayName: "Jordan"
  });
  assert.equal(request.status, 400);
  assert.match((await request.json()).detail, /Only email verification/);
  assert.equal(deliveryCalled, false);
  assert.equal(harness.challenges.size, 0);

  const verification = await post(harness.baseUrl, "/verify-otp", {
    intent: "login", channel: "sms", identifier: "+14155552671", code: "123456"
  });
  assert.equal(verification.status, 400);
  assert.match((await verification.json()).detail, /Only email verification/);
});
