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
  assert.equal("mongoUri" in body, false);
  assert.equal("JWT_SECRET" in body, false);
  assert.equal("OTP_SECRET" in body, false);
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
