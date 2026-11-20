# Meetflow Production Authentication Audit

**Status: MEETFLOW — PRODUCTION AUTHENTICATION NOT VERIFIED**

## Findings

The repository and Vercel project state identify a direct cause for the reported `FUNCTION_INVOCATION_FAILED` at `/api/auth/google`: the Vercel project has no project environment variables configured, while `server/src/config.js` throws during module initialization unless `JWT_SECRET`, `OTP_SECRET`, and `MONGODB_URI` are available. The root `.env` is ignored by Git and is not part of the deployment. In an ESM deployment, `api/index.js` imports the Express app before the serverless handler runs, so the configuration exception occurs before the handler's MongoDB `try/catch` can return its normal 503 response.

With the current empty Vercel environment, the first expected startup exception is the missing/invalid `JWT_SECRET` check; after that is fixed, `OTP_SECRET` and `MONGODB_URI` are also mandatory. This diagnosis is source-backed, but the deployment's runtime exception could not be read directly: Vercel currently reports the inspected deployment as **Production / BLOCKED**, and requests to both `/api/auth/google` and `/api/health` return HTTP 302 to Vercel's SSO gate. No request logs were returned. Therefore the reported 500 was not reproducible from the currently accessible deployment URL.

## Architecture and authentication flow

- The React frontend starts at `client/src/main.jsx`, is built by Vite from the `client/` root, and outputs to `client/dist/`.
- The Express app is assembled in `server/src/app.js`. `api/index.js` exports it as a Vercel HTTP function and attempts a MongoDB connection before dispatching each request.
- `server/src/index.js` is the persistent Node entry point. It starts Express and a `ws` WebSocket server for meeting signaling. Vercel's `api/index.js` does not start that HTTP/WebSocket server.
- `vercel.json` rewrites `/api/*`, `/static/*`, and `/meetings` to the `api/index.js` function, with a final SPA fallback. This is an Express serverless adapter for ordinary HTTP requests, not a permanently running backend.
- The frontend uses same-origin relative URLs (`/api/...`); Vite proxies these paths to the local Express server during development. There is no production API base URL setting in the frontend.
- `server/src/auth.js` uses `google-auth-library` (`OAuth2Client`), not Passport. The login route is `GET /api/auth/google`; the callback is `GET /api/auth/google/callback`. The callback verifies OAuth state, verifies Google's ID token and verified email, creates a new Meetflow user or links/logs in an existing account, then sets the normal Meetflow session cookie.
- Email registration uses `POST /api/auth/request-otp` and `POST /api/auth/verify-otp`; password login/reset routes are also mounted at `/api/auth`. `GET /api/auth/me` checks the session and `POST /api/auth/logout` clears it.
- Sessions are signed tokens in an HttpOnly cookie; production mode enables `Secure`, and the cookie uses `SameSite=Lax`. Automated tests check cookie issuance, but do not verify browser persistence or logout end to end.
- Mongoose models are declared in `server/src/models.js`. `server/src/database.js` connects using `MONGODB_URI` and awaits `User.init()` and `Meeting.init()`. OTP and password-reset schemas declare their unique/TTL indexes, but their `.init()` calls are not explicitly awaited there. The Vercel handler catches a connection failure and returns HTTP 503; missing configuration throws earlier during imports.

## Files responsible

- `vercel.json` — routes HTTP requests into the serverless function.
- `api/index.js` — imports the app and connects MongoDB before dispatch.
- `server/src/config.js` — reads the root `.env` when present and validates required production settings at import time.
- `server/src/app.js` — mounts authentication at `/api/auth` and defines `/api/health`.
- `server/src/auth.js` — Google login/callback, OTP, password, session, and logout handlers.
- `server/src/database.js` and `server/src/models.js` — MongoDB connection, model, and index initialization.
- `client/src/main.jsx` and `vite.config.js` — same-origin frontend API paths and local development proxy.
- `server/src/index.js` — persistent backend startup and WebSocket signaling, which the Vercel function does not run.

## Deployment changes required

1. Configure the backend's environment through the hosting provider's secret/environment settings; do not copy the local `.env` into Git. The Vercel CLI reports no project variables in either Production or Preview. The local `.env` was checked only for variable presence; its values were not printed. It is ignored and untracked.
2. Use fresh MongoDB and Gmail credentials. Credentials previously exposed in the conversation must be rotated before they are configured on a host.
3. For an authentication-only Vercel function deployment, set the variables below in the Vercel environment used by that deployment and verify MongoDB Atlas connectivity from the function. Confirm that Atlas Network Access permits the chosen host. The existing handler supports normal Express HTTP routes once its imports and DB connection succeed.
4. For the complete application, deploy the existing Node service using `render.yaml` (or another persistent Node host) because meeting WebSocket signaling requires a long-running process. Route HTTP API traffic to that service and configure the meeting client to connect its WebSocket to the persistent backend. Vercel alone cannot provide the repository's persistent WebSocket server.
5. Select the canonical public frontend origin before configuring OAuth. In Google Cloud Console, set the authorized JavaScript origin to that origin (origin only). If the OAuth callback remains same-origin through Vercel, add `<canonical-origin>/api/auth/google/callback` as the authorized redirect URI and set `GOOGLE_REDIRECT_URI` to that exact URL. The callback path is confirmed; a stable public origin is not currently verified, so no deployment-specific URL is recommended for registration yet. If the callback is hosted directly on a separate backend domain, use that backend's callback URL instead and keep `CLIENT_ORIGIN` set to the frontend origin.
6. Keep SMTP and OAuth client secrets on the backend/function host. Never expose them as `VITE_*` variables.

## Required environment variable names

Vercel currently reports no project environment variables. Configure the following names as appropriate for the selected hosting architecture; no values are included in this report:

`NODE_ENV`, `PORT`, `CLIENT_ORIGIN`, `MONGODB_URI`, `JWT_SECRET`, `OTP_SECRET`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`.

`JWT_SECRET` and `OTP_SECRET` must each be at least 32 characters and must be different. `SMTP_*` is needed for email OTP and password reset. Google sign-in requires the client ID and secret; its redirect URI must exactly match Google Cloud Console. `PORT` is used by the persistent Node server and is not a replacement for Vercel function routing.

## Checks and actual results

| Check | Result |
|---|---|
| Vercel Production/Preview project environment variables | None listed by `vercel env ls production` or `vercel env ls preview`. |
| Vercel deployment metadata | Inspected deployment target is Production; state is BLOCKED. |
| Live `/api/auth/google` request | HTTP 302 to Vercel SSO gate; application handler was not observable. |
| Live `/api/health` request | HTTP 302 to Vercel SSO gate; backend health was not observable. |
| Vercel runtime request logs | No request-log records returned for the inspected deployment. |
| `npm test` | Passed: 11 tests, 0 failures. Includes mocked first-time and existing Google login, OTP verification/registration, password login and invalid credentials. These are in-process tests using test models/OAuth fakes, not live Google/MongoDB/SMTP tests. No explicit logout test was found. |
| `npm run build` | Passed: Vite 6.4.5 built `client/dist` successfully. |
| MongoDB connection from deployed backend | Not verified; the Vercel project has no configured `MONGODB_URI`, and the deployment is blocked. |
| Browser authentication flows | Not tested. The deployed endpoint is behind the Vercel SSO gate, and live OAuth/email services were not exercised. |
| Local `.env` handling | Present; required names were checked without reading values. `.env` is Git-ignored and not tracked. |

## Remaining blockers before the company demonstration

1. Unblock the Vercel deployment and configure fresh environment variables. The current deployment URL is not available for an unauthenticated end-to-end test.
2. Provide a rotated, reachable MongoDB Atlas URI in the host's settings and verify a real connection. Do not use the old exposed password.
3. Configure SMTP with a rotated app password and perform a controlled email OTP test to an authorized test inbox.
4. Configure Google OAuth credentials and an exact redirect URI using the final public origin; then complete real browser sign-in for both a new and existing authorized test account.
5. Deploy the persistent Node backend and verify WebSocket/WebRTC signaling for the complete meeting demo. This is separate from the Vercel HTTP function.
6. Verify session persistence, protected-route access, logout, and invalid-credential handling in a browser after the deployment is reachable.

No source code or deployment settings were modified for this audit; this report is the only new artifact.
