# Meetflow Production Deployment Final Checklist

**Audit scope:** local `vercel-preview` checkout; no deployment or external account changes were made.

## Architecture findings

- The React/Vite frontend entry point is `client/src/main.jsx`. Vite uses `client/` as its root, reads the repository root `.env`, and produces `client/dist/`.
- The persistent Express 5 backend entry point is `server/src/index.js`; `npm start` runs it. It binds to `0.0.0.0` and the configured `PORT` (default `8000`).
- MongoDB is configured through `MONGODB_URI` and Mongoose. Startup connects to MongoDB and initializes User, OTP, password-reset, and Meeting model indexes before opening the HTTP listener.
- Google OAuth is implemented with `google-auth-library`. Express mounts `/api/auth/google` and `/api/auth/google/callback` under `/api/auth`.
- Production Vercel configuration serves the SPA only. Render runs Express, REST APIs, the meeting page, and the WebSocket upgrade endpoint. WebRTC media travels peer-to-peer; the server relays signaling messages.
- There is no server-side upload or durable recording store. Meeting recordings are created and downloaded in the browser. Static meeting assets are served from `app/static/` by Express.

## Root cause of the current Vercel 500

The live Vercel deployment on `main` routes `/api/*` to the legacy Vercel function in `api/index.js`. Importing that function loads `server/src/config.js`, which requires `JWT_SECRET`, `OTP_SECRET`, and `MONGODB_URI` at module initialization. Vercel Production and Preview had no configured environment variables, and sanitized runtime logs identified the missing `JWT_SECRET` category. The import fails before the function can handle `/api/auth/google`, producing `FUNCTION_INVOCATION_FAILED`.

Adding only `JWT_SECRET` would not make this a suitable production backend: the remaining required settings and persistent database connection are also absent, and Vercel functions do not host this application's persistent WebSocket server. The `vercel-preview` configuration removes API-function routing and keeps Vercel responsible for static SPA delivery. It now also fails a Vercel build when the backend HTTPS origin is missing, preventing a broken frontend bundle.

The current production backend is not deployed on Render, so live database, mail, OAuth, WebSocket, and WebRTC flows remain unverified.

## Files changed locally

- `shared/runtime-config.js` — validates the backend URL required by Vercel builds.
- `vite.config.js` — fails a Vercel build if `VITE_API_BASE_URL` is missing or not HTTPS; local development remains allowed to use the Vite proxy.
- `server/src/config.js` — does not load `.env` when `NODE_ENV=test`, keeping automated tests independent of local credentials.
- `server/src/database.js` — initializes indexes for all four Mongoose models before startup completes.
- `server/src/app.js` — `/api/health` returns 200 only when Mongoose is connected, otherwise 503; the response contains readiness state but no configuration values.
- `server/src/index.js` and new `server/src/signaling.js` — keeps authenticated WebSocket upgrades in the server entry point and moves the existing room signaling behavior into a separately testable handler.
- `app/static/app.js` — adds an eight-attempt exponential WebSocket reconnect policy, clears stale peer connections after signaling disconnects, and avoids reconnecting after a user leaves.
- `server/test/app.test.js`, `server/test/signaling.test.js`, and `server/test/production-integration.test.js` — add health, public runtime configuration, Vercel build validation, SPA rewrite, and real WebSocket signaling coverage. `server/test/auth.test.js` now sets synthetic test OAuth settings, so the auth suite does not depend on production credentials in `.env`.
- This report.

No credentials were added to source or reports. `.env` remains ignored and untracked. A pattern scan of currently tracked working-tree files found no MongoDB URI with embedded credentials, private key block, or common provider token pattern. This is not a full historical Git-object scan. Earlier repository review found old data in Git history; no history was rewritten. Previously disclosed Atlas and Gmail credentials should be rotated before configuring hosting.

## Exact Render settings

Use a Render **Web Service** with the repository root as its root directory. The existing `render.yaml` specifies:

| Setting | Value |
|---|---|
| Runtime | Node |
| Root directory | Repository root (leave blank in the dashboard) |
| Build command | `npm ci && npm run build` |
| Start command | `npm start` |
| Health check path | `/api/health` |
| Node requirement | `package.json` engines: `>=20` |
| Instances | One instance until WebSocket room state is moved to shared storage |

Render supplies `PORT`; the backend listens on that port and binds `0.0.0.0`. It waits for MongoDB and model index initialization before listening. The health endpoint returns 503 if MongoDB is disconnected.

For initial validation, create a separate Render Preview/staging service from `vercel-preview` and use staging credentials/data. Do not point a company demonstration at the existing production database until the service settings and data access are reviewed. Once preview acceptance is complete and separately approved, configure the production service from `main`.

## Exact Vercel settings

Use the repository root as the Vercel project root. `vercel.json` defines `npm ci`, `npm run build`, output `client/dist`, and the SPA fallback `/:path*` to `/index.html`. It contains no API-function rewrite. Keep the existing Vercel Production Branch on `main`; use the `vercel-preview` branch for Preview validation after the local changes are reviewed and authorized for push.

Set `VITE_API_BASE_URL` in Vercel Preview and Production to the corresponding Render HTTPS origin (origin only, no path). The Render hostname does not exist yet, so this value cannot be filled in safely. The build now fails instead of silently shipping with an empty API origin. Vite's local development proxy remains in effect when this variable is blank outside a Vercel build.

For the current production frontend, Render `CLIENT_ORIGIN` must be exactly `https://meetflow-eta-indol.vercel.app`. For a Preview service, use that Preview deployment's exact origin instead. The production Vercel `VITE_API_BASE_URL` must be `https://<actual-render-service-domain>` once Render creates the hostname.

## Environment variable names

**Vercel:**

- `VITE_API_BASE_URL`

**Render:**

- `NODE_ENV`
- `PORT` (provided by Render; do not set a conflicting fixed value)
- `CLIENT_ORIGIN`
- `MONGODB_URI`
- `JWT_SECRET`
- `OTP_SECRET`
- `SMTP_HOST`
- `SMTP_PORT`
- `SMTP_USER`
- `SMTP_PASSWORD`
- `SMTP_FROM`
- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI`
- `VITE_WS_URL` (optional; if blank, meeting signaling uses the same Render host)
- `SMTP_TEST_TO` (optional, only for the repository's explicit SMTP verification script)

Google values are required for Google sign-in; SMTP values are required for email OTP and password-reset delivery. JWT and OTP secrets must be distinct random values of at least 32 characters. Keep all backend credentials in Render's secret environment settings. Never create Vercel variables with backend secrets or a `VITE_` prefix.

## Google Cloud Console

Set Render `GOOGLE_REDIRECT_URI` and add the same value as an **Authorized redirect URI** in the Google OAuth Web Client:

```text
https://<actual-render-service-domain>/api/auth/google/callback
```

The Render hostname must be copied from the created service; it is not known yet. This implementation starts OAuth by navigating to the backend and does not use Google's browser JavaScript SDK, so it does not require an Authorized JavaScript origin. The callback validates OAuth state, creates or finds the account, issues the normal HttpOnly session cookie, and redirects to `CLIENT_ORIGIN`.

Production session cookies use `Secure` and `SameSite=None` for cross-origin requests. The default `*.vercel.app` and `*.onrender.com` domains are cross-site, and browser privacy controls may block that cookie. For reliable company demonstration login, prefer frontend and backend custom domains under the same registrable company domain and test in the target browser.

## Deployment order after review

1. Rotate the Atlas database password and Gmail app password previously disclosed in conversation. Create dedicated staging credentials and an isolated staging database for Preview testing.
2. Create the Render Preview service from `vercel-preview`; configure the Render variable names above, set `CLIENT_ORIGIN` to the exact Vercel Preview origin, and allow the Render service to reach the staging Atlas cluster.
3. Obtain the actual Render Preview hostname. Set Render `GOOGLE_REDIRECT_URI` to that hostname's callback URL and register it in Google Cloud Console. Configure SMTP and Google secrets only in Render.
4. Set Vercel Preview `VITE_API_BASE_URL` to the Render Preview HTTPS origin. Build and deploy a Preview only after explicit approval to push the reviewed local branch.
5. Verify Preview health, API/CORS, registration/OTP, password login/logout, Google login, meeting creation/joining, WebSocket signaling, two-browser WebRTC, and screen sharing. Test in the company's target browser for cookie behavior.
6. After Preview acceptance and explicit approval, configure the production Render service and Google redirect URI, set Vercel Production `VITE_API_BASE_URL`, then release the approved `main` integration. Do not merge to `main` before acceptance.

## Smoke tests and rollback

For each backend service, verify:

1. `GET https://<render-service-domain>/api/health` returns HTTP 200 and `database_ready: true` only after MongoDB connects.
2. The Vercel root and representative SPA routes load, and refreshing a route returns the app rather than a Vercel function error.
3. Browser network requests use the configured Render origin and allowed CORS response; credentialed session requests succeed.
4. Google OAuth returns to the intended frontend and sets an HttpOnly session; OTP email goes only to the authorized test recipient.
5. Two authenticated browser sessions can join one meeting, exchange offer/answer/ICE signaling, and establish peer media. Validate corporate-network behavior separately; current RTC config has STUN only and may require TURN.
6. Exercise disconnect/reconnect, participant leave, microphone/camera permissions, screen sharing, and recording download.

For a failed Preview, leave `main` and the live Production deployment untouched; disable or roll back the Preview deployment in Vercel and redeploy the previous Render staging release. For a later approved production release, use Vercel's previous successful deployment and Render's previous successful release as rollback targets. No deployment has been performed in this task.

## Verification results

- `npm test` — **21 passed, 0 failed**. Includes existing authentication tests for Google state/callback, first-time account creation, existing-account login, normal session issuance, password login, OTP registration/verification, invalid credentials, and reset flows. New real WebSocket tests cover peer announcements, targeted offer/answer/ICE relay, chat sanitization, participant capacity, and disconnect cleanup. The OAuth provider itself is mocked in unit tests.
- `npm run build` — **passed** with Vite 6.4.5; `client/dist/index.html` and static assets were generated.
- Vercel fail-fast check — **passed**: simulating a Vercel build with no `VITE_API_BASE_URL` produces the expected configuration error.
- `npm ls --depth=0` — **passed**; all declared direct dependencies resolve.
- `node --check` on changed JavaScript modules and `git diff --check` — **passed**.
- Test configuration — **isolated from `.env`**: auth and app tests use synthetic values, and the config loader skips `.env` in test mode.
- Isolated health test — **passed**: with no MongoDB connection, `/api/health` returns 503 and `database_ready: false` without secrets. This confirms readiness reporting, not live Atlas connectivity.
- `.env` — ignored and untracked; no contents were read into the report.
- Live production `/api/auth/google` and `/api/health` — prior read-only probe returned HTTP 500 `FUNCTION_INVOCATION_FAILED`; frontend SPA pages returned HTTP 200. No live Render backend exists to re-test.
- No live MongoDB, SMTP, Google OAuth, browser cookie, deployed WebSocket/WebRTC, or media-permission test was possible. The signaling tests use actual local WebSocket clients and the production signaling handler, but bypass the production MongoDB/session authorization upgrade for isolation.

## Remaining blockers and manual actions

1. Create the Render Preview service and obtain its real hostname; the backend is not deployed.
2. Configure Render and Vercel variables from the names above. Vercel Preview and Production currently have no environment variables configured.
3. Configure Atlas network access and a rotated staging database credential for Render; verify readiness from the actual service. The local laptop connection now passes, but Render connectivity is unverified.
4. Rotate the previously exposed Atlas and Gmail credentials before use. Avoid placing them in Git or Vercel.
5. Register the actual Render callback URI in Google Cloud Console and test with a controlled account in a browser.
6. Validate cross-site cookie behavior or adopt custom domains. Without a working session cookie, authenticated API calls and WebSocket authorization will fail.
7. Current WebRTC configuration uses Google STUN only. Company firewall/NAT conditions may require TURN; no TURN service is configured.
8. Room/presence state is process-local. Keep the Render service at one instance until shared coordination is implemented.
9. Recordings are browser-local downloads; durable upload/storage is not implemented.
10. Current changes exist only in the local `vercel-preview` working tree. No commit, push, merge, Vercel deployment, Render deployment, or hosted-account update was made.

### Earlier local Atlas attempt before cluster activation

That earlier local Mongoose attempt failed before authentication. DNS SRV resolved three nodes and TCP connections to port 27017 succeeded for all three; TLS handshakes with verification enabled were rejected with `ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR`. Mongoose returned `MongooseServerSelectionError` with `MongoNetworkError` for every node. Node 22.18.0, Mongoose 8.24.8, and MongoDB driver 6.20.0 are compatible with the repository's Node `>=20` requirement. No database reads or writes were attempted. The API process exits before listening, which explains the Vite proxy's `ECONNREFUSED` messages. The later successful retest below supersedes this result.

### Successful local Atlas retry

After the cluster was activated and the laptop IP was added, Mongoose connected to `meetflow`; all four models initialized and their indexes were present. A temporary collection write/read/delete/drop test passed and left no test collection. The backend is now listening on port 8000, direct and Vite-proxied health checks return HTTP 200, and the Vite frontend loads. `/api/auth/me` returns the expected unauthenticated HTTP 401; `/api/auth/google` reaches the OAuth initiation route and returns HTTP 302. These local results do not verify a full browser OAuth login or any hosted production service. The local Google callback URI is `http://127.0.0.1:5173/api/auth/google/callback`, which Vite proxies to Express. An unauthenticated WebSocket upgrade returns the expected HTTP 401. See `reports/mongodb-atlas-connection-report.md` for the sanitized results.
