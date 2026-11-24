# Meetflow Production Frontend/Backend Integration

**Status:** Integration changes implemented locally; deployment and live provider verification were not performed.

## Files changed

- `shared/runtime-config.js` — shared URL validation/selection for the Vite frontend and backend meeting client.
- `client/src/main.jsx` — routes auth/API fetches and meeting navigation to `VITE_API_BASE_URL`; retains credentialed requests and response handling; Google initiation uses the configured backend URL.
- `app/static/app.js` — uses the backend-provided runtime configuration for API calls and WebSocket signaling, includes credentials, and creates invite links for the configured frontend.
- `app/static/index.html` — loads the nonsecret runtime configuration before the meeting client script.
- `server/src/config.js` — validates public origins, port, production HTTPS/WSS, OAuth redirect path and scheme, MongoDB URI scheme, and distinct signing secrets; reads backend meeting runtime URLs.
- `server/src/cors.js` — exact-origin credentialed CORS, loopback-only development origins, and preflight handling. Non-CORS browser navigation GETs (including the Google callback) still reach their routes without granting cross-origin script access.
- `server/src/app.js` — installs CORS middleware and provides a no-store, nonsecret runtime configuration script for the Render-served meeting client; CSP includes configured API/realtime origins.
- `server/src/auth.js` — production session and OAuth-state cookies use `SameSite=None; Secure` for credentialed Vercel-to-Render requests; local cookies remain `SameSite=Lax`.
- `server/src/index.js` — accepts loopback development origins for WebSocket upgrades, logs only error class/code for connection failures, and reports the actual bind host/port.
- `server/test/auth.test.js` — asserts Google callback returns to the configured frontend and checks the environment-appropriate cookie policy.
- `server/test/production-integration.test.js` — tests API/WebSocket URL selection and CORS allow/reject/preflight/OAuth-navigation behavior.
- `vercel.json` — removed the Vercel function mapping/API rewrites; retained SPA fallback to `index.html`.
- `api/index.js` — removed the obsolete Vercel serverless Express entry point so Vercel no longer auto-builds the incomplete API function.
- `vite.config.js` — loads root `.env` values when Vite runs with `client/` as its root.
- `render.yaml` — exposes `VITE_WS_URL` as a Render service setting for the dynamically configured meeting client.
- `.env.example` — documents blank-by-default local API/WebSocket settings and the backend Google callback setup.
- `README.md` — documents the split Vercel/Render architecture and current production environment settings.

## Architecture changes

- Vercel now builds and serves the React/Vite SPA only. Its SPA fallback remains in place for client-side paths and refreshes.
- The Vercel build needs `VITE_API_BASE_URL` set to the Render backend HTTPS origin. The React auth UI sends its API requests directly to that origin with `credentials: "include"`.
- The existing meeting page remains served by Express on Render at `/meetings`. Express exposes a no-store `/static/runtime-config.js` containing only public origins. The meeting client uses the Render-provided `VITE_WS_URL` when set and otherwise derives `ws:`/`wss:` from its current backend page origin.
- Local React API and WebSocket calls remain relative and continue through the existing Vite proxy. Loopback WebSocket origins on alternate Vite ports are accepted in development.
- CORS returns the exact configured `CLIENT_ORIGIN`, never `*`, and allows credentials. Disallowed preflights and unsafe cross-origin requests are rejected. Google’s top-level callback navigation is allowed to reach the callback handler.
- The current authentication stores its HttpOnly session cookie on the Render API host. Production uses `SameSite=None; Secure` because the default Vercel and Render platform domains are cross-site. Browser privacy settings can block third-party cookies on those default domains; custom frontend/backend domains under the same registrable company domain are recommended and still require browser verification.
- OAuth initiation is a top-level navigation to Render. Render's callback URI is `https://<actual-render-service-domain>/api/auth/google/callback`; the callback sends the browser back to the exact `CLIENT_ORIGIN` frontend.

## Required Vercel environment variable names

- `VITE_API_BASE_URL` — Render HTTPS origin only (no path). Set separately for each Vercel environment that should talk to that backend.

No secret belongs in a Vercel `VITE_*` variable. The active meeting WebSocket client is served by Render, so `VITE_WS_URL` is configured on Render rather than relied upon as a Vercel build variable.

## Required Render environment variable names

`NODE_ENV`, `PORT` (Render-provided), `CLIENT_ORIGIN`, `MONGODB_URI`, `JWT_SECRET`, `OTP_SECRET`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `VITE_WS_URL`.

`VITE_WS_URL` is a public WSS origin for the Render meeting client and may be left empty to use the same-host fallback. `GOOGLE_REDIRECT_URI` must use the actual Render service host and exact `/api/auth/google/callback` path. Backend secrets stay in Render's environment/secret settings. Previously exposed MongoDB and Gmail credentials should be rotated before configuring hosting.

## Google OAuth production configuration

Set Render `GOOGLE_REDIRECT_URI` to:

```text
https://<actual-render-service-domain>/api/auth/google/callback
```

Add this exact URI as an Authorized redirect URI in the Google OAuth Web Client. The actual Render hostname is assigned by Render and was not available because no service was created. Set Render `CLIENT_ORIGIN` to the exact Vercel frontend origin. The current implementation uses the backend OAuth redirect flow and does not load Google's JavaScript SDK, so an Authorized JavaScript origin is not required by this implementation.

## Local development

1. Copy `.env.example` to `.env` only if `.env` does not already exist. Keep `CLIENT_ORIGIN` aligned to the Vite origin (normally `http://127.0.0.1:5173`).
2. Leave `VITE_API_BASE_URL` and `VITE_WS_URL` blank for the local Vite proxy and same-host WebSocket fallback.
3. Configure local MongoDB or Atlas plus valid, distinct `JWT_SECRET` and `OTP_SECRET`; configure SMTP for email flows and Google OAuth if those flows are being tested.
4. Run `npm ci`, then `npm run dev`, and open the URL Vite reports. The existing Vite proxies forward `/api`, `/static`, `/meetings`, and `/ws` to the Express server.

For a production-like frontend build, set `VITE_API_BASE_URL` to the reachable backend HTTPS origin before running `npm run build`. A browser needs the backend's configured `CLIENT_ORIGIN` to exactly match the frontend's scheme and host.

## Verification results

- `npm test`: **15 passed, 0 failed**. New coverage checks API base URL selection, WSS derivation/override/local fallback, exact-origin CORS, rejection of an untrusted origin, preflight, and external Google callback navigation. Existing OAuth callback tests also assert the return frontend origin.
- `npm run build`: **passed**, Vite 6.4.5 emitted `client/dist`.
- `npm ls --depth=0`: **passed**, all declared direct dependencies resolve. No CORS package was added; the implementation uses a small local middleware.
- `node --check` on server entry/config/app/auth/CORS, Vite config, shared URL module, and meeting client: **passed**.
- Isolated local Express route checks: `/api/health` returned HTTP 200 without secret fields; allowed-origin preflight returned HTTP 204 with exact-origin and credentials headers; an untrusted-origin POST returned HTTP 403 before its route; `/static/runtime-config.js` returned HTTP 200, was `no-store`, and contained no backend secret fields.
- No deployment was made. No live MongoDB, SMTP, Google OAuth, hosted WebSocket, WebRTC media, or browser cookie behavior was tested.

## Remaining deployment blockers

1. Create/configure the Render service and obtain its actual HTTPS hostname. Set its environment variables and confirm MongoDB Atlas network access using rotated credentials.
2. Set Vercel `VITE_API_BASE_URL` and Render `CLIENT_ORIGIN` to the final production origins, then rebuild/redeploy through the hosting dashboards after review.
3. Register the actual Render callback URI in Google Cloud, configure fresh OAuth credentials in Render, then complete a browser sign-in test.
4. Configure fresh SMTP credentials in Render and verify OTP delivery to an authorized test mailbox.
5. Verify browser cookie behavior. Default `*.vercel.app` and `*.onrender.com` deployments are cross-site; some browsers block third-party cookies even with `SameSite=None; Secure`. Custom domains under the same company domain are recommended.
6. WebSocket room membership remains in a process-local `Map`; keep Render at one instance until shared room/presence coordination is implemented. WebRTC currently uses STUN only; test company networks and add a TURN service if needed.
7. No server upload implementation exists. Recordings are intentionally browser-local downloads; no durable server recording storage is configured.

No code was deployed, committed, or pushed.
