import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { apiUrl, createRuntimeConfig, meetingWebSocketUrl } from "../../shared/runtime-config.js";
import { createCorsMiddleware } from "../src/cors.js";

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
  const harness = await openCorsHarness({ clientOrigin: "https://app.example.com", nodeEnv: "production" });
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

  const rejected = await fetch(`${harness.baseUrl}/resource`, {
    method: "POST",
    headers: { Origin: "https://untrusted.example", "Content-Type": "application/json" },
    body: "{}"
  });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.has("access-control-allow-origin"), false);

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
