import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { apiUrl, apiUrlForPage, consumePasswordResetToken, createRuntimeConfig, googleAuthUrl, meetingWebSocketUrl, resolveGoogleRedirectUri, safeMeetingDestination, validateApiBaseUrlForBuild } from "../../shared/runtime-config.js";
import { parseApiResponse } from "../../shared/api-response.js";
import { createCorsMiddleware } from "../src/cors.js";
import { authErrorMessage } from "../../client/src/auth-errors.js";

test("Google OAuth failure URL displays a clear Meetflow error without reflecting query input", () => {
  assert.equal(
    authErrorMessage("?authError=google_failed"),
    "Google sign-in could not be completed. Please try again."
  );
  const attackerInput = "?authError=%3Cimg%20src=x%20onerror=alert(1)%3E";
  const message = authErrorMessage(attackerInput);
  assert.equal(message, "Google sign-in could not be completed. Please try again.");
  assert.equal(message.includes("img"), false);
  for (const key of ["constructor", "__proto__", "toString"]) {
    assert.equal(authErrorMessage(`?authError=${key}`), "Google sign-in could not be completed. Please try again.");
  }
  assert.equal(authErrorMessage(""), "");
});

test("API base URL selection preserves relative local requests and normalizes production origins", () => {
  const local = createRuntimeConfig({ apiBaseUrl: "", pageProtocol: "http:", pageHost: "127.0.0.1:5173" });
  assert.equal(local.apiBaseUrl, "");
  assert.equal(apiUrl("/api/auth/me", local.apiBaseUrl), "/api/auth/me");

  const production = createRuntimeConfig({
    apiBaseUrl: "https://meetflow-api.example.com/",
    pageProtocol: "https:",
    pageHost: "meetflow.example.com"
  });
  assert.equal(production.apiBaseUrl, "https://meetflow-api.example.com");
  assert.equal(apiUrl("/api/auth/me", production.apiBaseUrl), "https://meetflow-api.example.com/api/auth/me");
});

test("Vercel builds fail safely when the backend origin is missing or insecure", () => {
  assert.equal(validateApiBaseUrlForBuild("", { isVercelBuild: false }), "");
  assert.equal(validateApiBaseUrlForBuild("https://api.example.com", { isVercelBuild: true }), "https://api.example.com");
  assert.throws(() => validateApiBaseUrlForBuild("", { isVercelBuild: true }), /VITE_API_BASE_URL must be set/);
  assert.throws(() => validateApiBaseUrlForBuild("http://api.example.com", { isVercelBuild: true }), /must use HTTPS/);
  assert.throws(() => validateApiBaseUrlForBuild("https://127.0.0.1:8000", { isVercelBuild: true }), /public backend origin/);
  assert.throws(() => validateApiBaseUrlForBuild("https://localhost:8000", { isVercelBuild: true }), /public backend origin/);
});

test("API URL selection keeps Vite proxy paths local and refuses Vercel same-origin fallbacks", () => {
  assert.equal(apiUrlForPage("/api/auth/me", "", "127.0.0.1"), "/api/auth/me");
  assert.equal(
    apiUrlForPage("/api/auth/me", "https://meetflow-api.example.com", "meetflow-preview.vercel.app"),
    "https://meetflow-api.example.com/api/auth/me"
  );
  assert.throws(
    () => apiUrlForPage("/api/auth/me", "", "meetflow-preview.vercel.app"),
    /VITE_API_BASE_URL is missing/
  );
  assert.throws(
    () => apiUrlForPage("/api/auth/me", "http://api.example.com", "meetflow-preview.vercel.app"),
    /must use HTTPS/
  );
});

test("hosted Google Sign-In starts directly on the configured Render backend", () => {
  const url = new URL(googleAuthUrl(
    "https://meetflow-backend.example.com",
    "https://meetflow-eta-indol.vercel.app"
  ));
  assert.equal(url.origin, "https://meetflow-backend.example.com");
  assert.equal(url.pathname, "/api/auth/google");
  assert.equal(url.searchParams.get("return_origin"), "https://meetflow-eta-indol.vercel.app");
  assert.equal(/127\.0\.0\.1|localhost/i.test(url.toString()), false);

  assert.throws(
    () => googleAuthUrl("", "https://meetflow-eta-indol.vercel.app"),
    /VITE_API_BASE_URL is missing/
  );

  const local = new URL(googleAuthUrl("", "http://127.0.0.1:5173"));
  assert.equal(local.href, "http://127.0.0.1:5173/api/auth/google?return_origin=http%3A%2F%2F127.0.0.1%3A5173");
});

test("post-auth next destinations are limited to same-origin meeting paths", () => {
  const origin = "https://meetflow.example.com";
  const backslashRedirect = "/" + String.fromCharCode(92) + "attacker.example/path";
  assert.equal(new URL(backslashRedirect, origin).origin, "https://attacker.example");
  assert.equal(safeMeetingDestination(backslashRedirect, origin), "");
  assert.equal(safeMeetingDestination("/meetings", origin), "/meetings");
  assert.equal(safeMeetingDestination("/meetings?meeting=ab12cd34", origin), "/meetings?meeting=AB12CD34");
  for (const value of [
    "//attacker.example/path",
    "/\\\\attacker.example/path",
    "/" + String.fromCharCode(92) + "attacker.example/path",
    "/meetings\\@attacker.example/path",
    "/%5c%5cattacker.example/path",
    "https://attacker.example/path",
    "/login",
    "/meetings?meeting=BAD&next=https://attacker.example",
    "/meetings?meeting=short"
  ]) {
    assert.equal(safeMeetingDestination(value, origin), "", `expected rejection for ${JSON.stringify(value)}`);
  }
});

test("password reset tokens are consumed from fragments and removed from the address", () => {
  const fragmented = consumePasswordResetToken("https://app.example.com/reset-password?source=email#token=temporary-reset-token");
  assert.equal(fragmented.token, "temporary-reset-token");
  assert.equal(fragmented.cleanUrl, "/reset-password?source=email");

  const legacyQuery = consumePasswordResetToken("https://app.example.com/reset-password?token=legacy-reset-token");
  assert.equal(legacyQuery.token, "legacy-reset-token");
  assert.equal(legacyQuery.cleanUrl, "/reset-password");

  assert.deepEqual(consumePasswordResetToken("not-a-url"), { token: "", cleanUrl: "" });
});

test("production Google callback requires the configured public backend URI and keeps local dev fallback", () => {
  const productionCallback = "https://meetflow-backend.example.com/api/auth/google/callback";
  assert.equal(resolveGoogleRedirectUri(productionCallback, "https://meetflow-eta-indol.vercel.app", {
    isProduction: true,
    googleEnabled: true
  }), productionCallback);
  assert.throws(() => resolveGoogleRedirectUri("", "https://meetflow-eta-indol.vercel.app", {
    isProduction: true,
    googleEnabled: true
  }), /must be explicitly set/);
  assert.throws(() => resolveGoogleRedirectUri("http://127.0.0.1:5173/api/auth/google/callback", "https://meetflow-eta-indol.vercel.app", {
    isProduction: true,
    googleEnabled: true
  }), /public HTTPS origin/);
  assert.throws(() => resolveGoogleRedirectUri("https://localhost/api/auth/google/callback", "https://meetflow-eta-indol.vercel.app", {
    isProduction: true,
    googleEnabled: true
  }), /public HTTPS origin/);
  assert.equal(resolveGoogleRedirectUri("", "http://127.0.0.1:5173", {
    isProduction: false,
    googleEnabled: true
  }), "http://127.0.0.1:5173/api/auth/google/callback");
});

test("API response parsing rejects HTML SPA fallbacks and preserves JSON auth errors", async () => {
  const html = new Response("<!doctype html><html><body>SPA</body></html>", {
    status: 200,
    headers: { "Content-Type": "text/html" }
  });
  await assert.rejects(parseApiResponse(html), /web page instead of JSON/);

  const unauthorized = new Response(JSON.stringify({ detail: "Please sign in to continue." }), {
    status: 401,
    headers: { "Content-Type": "application/json; charset=utf-8" }
  });
  await assert.rejects(parseApiResponse(unauthorized), error => error.status === 401 && /Please sign in/.test(error.message));

  const notModified = new Response(null, { status: 304 });
  await assert.rejects(parseApiResponse(notModified), error => error.status === 304);

  const success = new Response(JSON.stringify({ user: { id: "test-user" } }), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
  assert.deepEqual(await parseApiResponse(success), { user: { id: "test-user" } });
});

test("Vercel meeting list filtering shows all saved meetings when search is empty", async () => {
  const { filterMeetings } = await import("../../app/static/meeting-list.js");
  const meetings = [
    { title: "Weekly sync", description: "Roadmap", code: "AB12CD34", scheduled_at: "2030-01-01T10:00:00Z" },
    { title: "Quick check-in", description: "", code: "EF56GH78", scheduled_at: null }
  ];

  assert.deepEqual(filterMeetings(meetings, "", "all"), meetings);
  assert.deepEqual(filterMeetings(meetings, "", "scheduled"), [meetings[0]]);
  assert.deepEqual(filterMeetings(meetings, "", "instant"), [meetings[1]]);
  assert.deepEqual(filterMeetings(meetings, "roadmap", "all"), [meetings[0]]);
  assert.deepEqual(filterMeetings(meetings, "no match", "all"), []);
});

test("WebSocket URL selection uses configured WSS, derives from HTTPS API, or falls back locally", () => {
  const explicit = createRuntimeConfig({
    apiBaseUrl: "https://api.example.com",
    webSocketUrl: "wss://realtime.example.com/",
    pageProtocol: "https:",
    pageHost: "app.example.com"
  });
  assert.equal(explicit.webSocketBaseUrl, "wss://realtime.example.com");
  assert.equal(meetingWebSocketUrl({
    webSocketUrl: explicit.webSocketBaseUrl,
    apiBaseUrl: explicit.apiBaseUrl,
    pageProtocol: "https:",
    pageHost: "app.example.com",
    room: "AB12CD34",
    participantId: "person-1"
  }), "wss://realtime.example.com/ws/AB12CD34/person-1");

  const derived = createRuntimeConfig({ apiBaseUrl: "https://api.example.com", pageProtocol: "https:", pageHost: "app.example.com" });
  assert.equal(derived.webSocketBaseUrl, "wss://api.example.com");
  const local = createRuntimeConfig({ pageProtocol: "http:", pageHost: "127.0.0.1:8000" });
  assert.equal(local.webSocketBaseUrl, "ws://127.0.0.1:8000");
  assert.throws(() => createRuntimeConfig({ webSocketUrl: "ws://api.example.com", pageProtocol: "https:", pageHost: "app.example.com" }), /WSS/);
});

async function openCorsHarness(options) {
  const express = (await import("express")).default;
  const app = express();
  app.use(createCorsMiddleware(options));
  app.post("/resource", (_req, res) => res.json({ ok: true }));
  app.post("/api/auth/google/callback", express.urlencoded({ extended: false }), (_req, res) => res.json({ accepted: true }));
  app.get("/oauth/callback", (_req, res) => res.redirect("https://app.example.com/welcome"));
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

test("CORS permits only the configured production origin with credentialed preflight", async t => {
  const harness = await openCorsHarness({
    clientOrigin: "https://app.example.com",
    clientOrigins: ["https://preview.example.test"],
    nodeEnv: "production"
  });
  t.after(() => harness.close());

  const preflight = await fetch(`${harness.baseUrl}/resource`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://app.example.com",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type"
    }
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "https://app.example.com");
  assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");
  assert.doesNotMatch(preflight.headers.get("access-control-allow-origin"), /\*/);

  const preview = await fetch(`${harness.baseUrl}/resource`, {
    method: "POST",
    headers: { Origin: "https://preview.example.test", "Content-Type": "application/json" },
    body: "{}"
  });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get("access-control-allow-origin"), "https://preview.example.test");

  const rejected = await fetch(`${harness.baseUrl}/resource`, {
    method: "POST",
    headers: { Origin: "https://untrusted.example", "Content-Type": "application/json" },
    body: "{}"
  });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.has("access-control-allow-origin"), false);

  const lookalike = await fetch(`${harness.baseUrl}/resource`, {
    method: "POST",
    headers: { Origin: "https://preview.example.test.attacker.example", "Content-Type": "application/json" },
    body: "{}"
  });
  assert.equal(lookalike.status, 403);

  const googleFormPost = await fetch(`${harness.baseUrl}/api/auth/google/callback`, {
    method: "POST",
    headers: { Origin: "https://accounts.google.com", "Content-Type": "application/x-www-form-urlencoded" },
    body: "state=mock-state&code=mock-code"
  });
  assert.equal(googleFormPost.status, 200);
  assert.equal(googleFormPost.headers.has("access-control-allow-origin"), false);

  const forgedGooglePost = await fetch(`${harness.baseUrl}/api/auth/google/callback`, {
    method: "POST",
    headers: { Origin: "https://attacker.example", "Content-Type": "application/x-www-form-urlencoded" },
    body: "state=mock-state&code=mock-code"
  });
  assert.equal(forgedGooglePost.status, 403);

  const oauthCallback = await fetch(`${harness.baseUrl}/oauth/callback`, {
    headers: { Origin: "https://accounts.google.com" },
    redirect: "manual"
  });
  assert.equal(oauthCallback.status, 302);
  assert.equal(oauthCallback.headers.get("location"), "https://app.example.com/welcome");
  assert.equal(oauthCallback.headers.has("access-control-allow-origin"), false);
});

test("CORS accepts loopback development origins without opening production origins", async t => {
  const development = await openCorsHarness({ clientOrigin: "http://127.0.0.1:5173", nodeEnv: "development" });
  t.after(() => development.close());
  const local = await fetch(`${development.baseUrl}/resource`, { method: "POST", headers: { Origin: "http://localhost:5180" }, body: "{}" });
  assert.equal(local.status, 200);
  assert.equal(local.headers.get("access-control-allow-origin"), "http://localhost:5180");

  const production = await openCorsHarness({ clientOrigin: "https://app.example.com", nodeEnv: "production" });
  t.after(() => production.close());
  const localFromProduction = await fetch(`${production.baseUrl}/resource`, { method: "POST", headers: { Origin: "http://localhost:5173" }, body: "{}" });
  assert.equal(localFromProduction.status, 403);
});

test("Vercel serves the SPA fallback without routing application APIs to a serverless function", async () => {
  const configPath = fileURLToPath(new URL("../../vercel.json", import.meta.url));
  const config = JSON.parse(await readFile(configPath, "utf8"));
  assert.equal(config.outputDirectory, "client/dist");
  assert.deepEqual(config.rewrites, [{ source: "/:path*", destination: "/index.html" }]);
  assert.equal("functions" in config, false);
});
