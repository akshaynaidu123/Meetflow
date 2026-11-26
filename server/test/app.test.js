import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

process.env.NODE_ENV = "test";
process.env.CLIENT_ORIGIN = "http://127.0.0.1:5173";
process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/meetflow-health-test";
process.env.JWT_SECRET = "test-health-jwt-secret-with-at-least-32-characters";
process.env.OTP_SECRET = "different-test-health-otp-secret-with-32-chars";

const { app } = await import("../src/app.js");

async function openAppHarness() {
  const server = createServer(app);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  };
}

test("health reports MongoDB readiness without leaking configuration", async t => {
  const harness = await openAppHarness();
  t.after(() => harness.close());

  const response = await fetch(`${harness.baseUrl}/api/health`);
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.status, "degraded");
  assert.equal(body.database, "mongodb");
  assert.equal(body.database_ready, false);
  assert.match(body.room_capacity_note, /admission limit is 100/);
  assert.doesNotMatch(body.room_capacity_note, /built for up to 100 participants/i);
  assert.equal("mongoUri" in body, false);
  assert.equal("JWT_SECRET" in body, false);
  assert.equal("OTP_SECRET" in body, false);
});

test("meeting API requires authentication and marks private responses non-cacheable", async t => {
  const harness = await openAppHarness();
  t.after(() => harness.close());

  const response = await fetch(`${harness.baseUrl}/api/meetings`);
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { detail: "Please sign in to continue." });

  const profile = await fetch(`${harness.baseUrl}/api/profile`);
  assert.equal(profile.status, 401);
  assert.equal(profile.headers.get("cache-control"), "no-store");
  assert.deepEqual(await profile.json(), { detail: "Please sign in to continue." });
});

test("invalid JSON API bodies return a non-cacheable 400 response", async t => {
  const harness = await openAppHarness();
  t.after(() => harness.close());

  const response = await fetch(`${harness.baseUrl}/api/meetings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{"
  });
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { detail: "Request body must be valid JSON." });
});

test("meeting runtime configuration is no-store and contains only public origins", async t => {
  const harness = await openAppHarness();
  t.after(() => harness.close());

  const response = await fetch(`${harness.baseUrl}/static/runtime-config.js`);
  const body = await response.text();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(body, /apiBaseUrl/);
  assert.match(body, /webSocketUrl/);
  assert.doesNotMatch(body, /MONGODB_URI|JWT_SECRET|OTP_SECRET|SMTP_PASSWORD|GOOGLE_CLIENT_SECRET/);
});

test("Render serves the meeting ES modules with JavaScript content types", async t => {
  const harness = await openAppHarness();
  t.after(() => harness.close());

  for (const asset of ["app.js", "api-response.js", "meeting-list.js", "ice-candidate-queue.js"]) {
    const response = await fetch(`${harness.baseUrl}/static/${asset}`);
    assert.equal(response.status, 200, asset);
    assert.match(response.headers.get("content-type"), /javascript/i, asset);
  }
});

test("meeting workspace exposes profile settings and calls the protected profile APIs", async t => {
  const harness = await openAppHarness();
  t.after(() => harness.close());

  const page = await fetch(`${harness.baseUrl}/static/index.html`).then(response => response.text());
  const client = await fetch(`${harness.baseUrl}/static/app.js`).then(response => response.text());
  assert.match(page, /id="openProfile"/);
  assert.match(client, /\/api\/profile/);
  assert.match(client, /\/api\/profile\/avatar/);
  assert.match(client, /\/api\/profile\/password\/change/);
  assert.match(client, /credentials:"include"/);
});

test("meeting workspace copy does not promise account-free access or unverified room capacity", async t => {
  const harness = await openAppHarness();
  t.after(() => harness.close());

  const page = await fetch(`${harness.baseUrl}/static/index.html`).then(response => response.text());
  assert.doesNotMatch(page, /No account needed/i);
  assert.doesNotMatch(page, /No account required/i);
  assert.doesNotMatch(page, /100\+ people/i);
  assert.match(page, /Sign in securely · Invite your team/);
});
