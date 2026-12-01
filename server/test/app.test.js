import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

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

test("poll reads, creation, voting, and host controls remain authenticated", async t => {
  const harness = await openAppHarness();
  t.after(() => harness.close());
  const cases = [
    ["GET", "/api/meetings/AB12CD34/polls"],
    ["POST", "/api/meetings/AB12CD34/polls"],
    ["POST", "/api/meetings/AB12CD34/polls/0123456789abcdef01234567/vote"],
    ["PATCH", "/api/meetings/AB12CD34/polls/0123456789abcdef01234567/end"]
  ];
  for (const [method, path] of cases) {
    const response = await fetch(`${harness.baseUrl}${path}`, {
      method,
      headers: method === "GET" ? {} : { "Content-Type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify({ question: "Question", options: ["A", "B"], optionIndex: 0 })
    });
    assert.equal(response.status, 401, `${method} ${path}`);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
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

test("Render serves the meeting assets with correct content types", async t => {
  const harness = await openAppHarness();
  t.after(() => harness.close());

  for (const asset of ["app.js", "api-response.js", "meeting-list.js", "ice-candidate-queue.js", "meeting-redesign.css"]) {
    const response = await fetch(`${harness.baseUrl}/static/${asset}`);
    assert.equal(response.status, 200, asset);
    assert.match(response.headers.get("content-type"), asset.endsWith(".css") ? /text\/css/i : /javascript/i, asset);
  }
});

test("Render directs the root to Vercel and protects the meeting page shell from direct static access", async t => {
  const harness = await openAppHarness();
  t.after(() => harness.close());

  const root = await fetch(`${harness.baseUrl}/?token=do-not-forward`, { redirect: "manual" });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get("location"), "http://127.0.0.1:5173");
  assert.doesNotMatch(root.headers.get("location"), /token=/);

  const meetingPage = await fetch(`${harness.baseUrl}/meetings?meeting=AB12CD34`, { redirect: "manual" });
  assert.equal(meetingPage.status, 302);
  const login = new URL(meetingPage.headers.get("location"));
  assert.equal(login.origin, "http://127.0.0.1:5173");
  assert.equal(login.searchParams.get("next"), "/meetings?meeting=AB12CD34");

  const directPage = await fetch(`${harness.baseUrl}/static/index.html`);
  assert.equal(directPage.status, 404);
  const encodedDirectPage = await fetch(`${harness.baseUrl}/static/%69ndex.html`);
  assert.equal(encodedDirectPage.status, 404);

  const obsoleteApi = await fetch(`${harness.baseUrl}/api/legacy`);
  assert.equal(obsoleteApi.status, 404);
  assert.deepEqual(await obsoleteApi.json(), { detail: "Route not found." });
});

test("meeting workspace exposes profile settings and calls the protected profile APIs", async t => {
  const pagePath = fileURLToPath(new URL("../../app/static/index.html", import.meta.url));
  const page = await readFile(pagePath, "utf8");
  const harness = await openAppHarness();
  t.after(() => harness.close());
  const client = await fetch(`${harness.baseUrl}/static/app.js`).then(response => response.text());
  assert.match(page, /id="openProfile"/);
  assert.match(client, /\/api\/profile/);
  assert.match(client, /\/api\/profile\/avatar/);
  assert.match(client, /\/api\/profile\/password\/change/);
  assert.match(client, /credentials:"include"/);
});

test("meeting workspace copy does not promise account-free access or unverified room capacity", async t => {
  const pagePath = fileURLToPath(new URL("../../app/static/index.html", import.meta.url));
  const page = await readFile(pagePath, "utf8");
  assert.doesNotMatch(page, /No account needed/i);
  assert.doesNotMatch(page, /No account required/i);
  assert.doesNotMatch(page, /100\+ people/i);
  assert.match(page, /Sign in securely · Invite your team/);
});

test("meeting room exposes real collaboration, meeting status, and accessibility controls", async t => {
  const pagePath = fileURLToPath(new URL("../../app/static/index.html", import.meta.url));
  const page = await readFile(pagePath, "utf8");
  const client = await readFile(new URL("../../app/static/app.js", import.meta.url), "utf8");
  assert.match(page, /id="meetingElapsed"/);
  assert.match(page, /id="participantCount"/);
  assert.match(page, /data-panel="polls"/);
  assert.match(page, /id="whiteboardBtn"/);
  assert.match(client, /getStats\(\)/);
  assert.match(client, /whiteboard-stroke/);
  assert.match(client, /credentials:"include"/);
  assert.match(client, /speech recognition/);
});

test("standalone Express-served meeting client parses independently of the Vite build", () => {
  const sourcePath = fileURLToPath(new URL("../../app/static/app.js", import.meta.url));
  const result = spawnSync(process.execPath, ["--check", sourcePath], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});
