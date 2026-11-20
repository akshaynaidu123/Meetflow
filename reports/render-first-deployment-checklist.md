# Meetflow First Render Backend Deployment Checklist

**Status:** audited locally; not deployed. No Git commit/push/merge and no Render, Vercel, Atlas, or Google Cloud settings were changed.

## Repository and branch state

- Current branch is `vercel-preview`, tracking `origin/vercel-preview`. The integration commit is present on that branch, with additional local uncommitted changes from the current setup work. No files are staged.
- `main` is still the Vercel production branch and is older. It contains `api/index.js` and lacks the integration branch's `server/src/cors.js` and `shared/runtime-config.js`; therefore `main` does not yet contain the required split Vercel/Render integration.
- The local changes must be reviewed and explicitly committed/pushed to `vercel-preview` before Render can deploy those exact changes. Render cannot deploy uncommitted workspace files.
- There is no `server/package.json`; install and build from the repository root using the root `package.json` and `package-lock.json`.
- `.env` is ignored and untracked. The working tree credential-pattern scan found no matches in tracked or untracked project files. The scan did not rewrite or verify all historical Git objects; prior review found old database content in history, which remains untouched.

## Exact Render configuration from `render.yaml`

| Render setting | Value / finding |
|---|---|
| Service type | Web Service (`type: web`), required for public HTTP and WebSocket traffic |
| Service name | `meetflow` |
| Source branch | Not set in YAML. Select `vercel-preview` for initial validation; do not select `main` for this integration yet. |
| Root directory | Repository root. `rootDir` is omitted, so leave the dashboard field blank. |
| Runtime | Node (`runtime: node`) |
| Node version | Root package and lock declare `>=20`, with no upper bound or exact patch. Local verification used Node 22.18.0. Render's current default for a newly created service is Node 24.22.1; this exact version has not been tested here. Pin a chosen supported version or bounded range before relying on reproducible builds. |
| Build command | `npm ci && npm run build` |
| Start command | `npm start` (`node server/src/index.js`) |
| Health check path | `/api/health` |
| Public port / bind | Render supplies `PORT`; the backend reads it and listens on `0.0.0.0`. Do not set a fixed port in Render. |
| Region | Not set; Render's Blueprint default is Oregon. Choose intentionally, preferably near the Atlas cluster, before creating the service. |
| Plan | Not set. Render's current Blueprint default for a new web service is `0.5c-512mb` (paid). Confirm the plan and billing before applying the Blueprint. |
| Instances | Not set; keep one instance because meeting rooms and participant state live in a process-local `Map`. |

The Node range should be bounded: Render's Node version guide says an unbounded range such as `>=20` resolves to the latest release and recommends an upper bound. Render documents the current default as 24.22.1 for services created on or after 2026-10-21. [Render Node version guide](https://render.com/docs/node-version), [Blueprint YAML reference](https://render.com/docs/blueprint-spec).

## Required environment variables

Set backend values in Render only. The strings below are placeholders, not credentials.

| Platform | Name | Placeholder / setting | Notes |
|---|---|---|---|
| Render | `NODE_ENV` | `production` | Required. |
| Render | `PORT` | Render supplied | The app reads this automatically; do not pin it. |
| Render | `MONGODB_URI` | `<Atlas-generated SRV connection string targeting database meetflow>` | Required. Use a dedicated database user and keep the value only in Render's secret settings. |
| Render | `JWT_SECRET` | `<random value, at least 32 characters>` | Required; do not reuse the OTP secret. The Blueprint generates this value. |
| Render | `OTP_SECRET` | `<different random value, at least 32 characters>` | Required. The Blueprint generates this value. |
| Render | `CLIENT_ORIGIN` | `https://meetflow-eta-indol.vercel.app` | Required for the current production frontend; HTTPS origin only, no path. A Preview service must use its exact Vercel Preview origin. |
| Render | `SMTP_HOST` | `smtp.gmail.com` | Required for OTP and password-reset email. |
| Render | `SMTP_PORT` | `587` | STARTTLS. Do not use a Render Free service for this SMTP configuration; Free services cannot send outbound traffic on ports 25, 465, or 587. |
| Render | `SMTP_USER` | `<rotated Gmail account>` | Required for email flows. |
| Render | `SMTP_PASSWORD` | `<new Gmail app password>` | Required; set only in Render secrets. Previously disclosed app credentials should be rotated first. |
| Render | `SMTP_FROM` | `<verified sender address>` | Required for email flows. |
| Render | `GOOGLE_CLIENT_ID` | `<OAuth Web Client ID>` | Required for Google sign-in; keep backend value in Render. |
| Render | `GOOGLE_CLIENT_SECRET` | `<OAuth Web Client secret>` | Required for Google sign-in; secret only. |
| Render | `GOOGLE_REDIRECT_URI` | `https://<actual-render-host>.onrender.com/api/auth/google/callback` | Must exactly match the Google Cloud Authorized redirect URI. The host is not known until the service is created. |
| Render | `VITE_WS_URL` | `wss://<actual-render-host>.onrender.com` or blank | Optional; blank uses the same Render host fallback. If set, use WSS. |
| Vercel | `VITE_API_BASE_URL` | `https://<actual-render-host>.onrender.com` | Set for Preview and Production in Vercel, not Render. Do not put backend secrets in Vercel variables. |

`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` are optional as a group if Google sign-in is disabled. SMTP values are not startup requirements, but email OTP and password-reset flows will not work without them. `PORT` is injected by Render. `SMTP_TEST_TO` is only needed when using the repository's explicit SMTP test script.

## Backend behavior verified from source

- `server/src/index.js` awaits MongoDB connection and all four Mongoose model indexes before listening. A MongoDB failure prevents the HTTP listener from starting.
- The Express app listens on `config.port` and binds to `0.0.0.0`, which is reachable through Render's proxy.
- `/api/health` returns 200 only when Mongoose is connected; it returns 503 while the database is unavailable and exposes no credentials.
- `server/src/cors.js` allows the exact configured `CLIENT_ORIGIN`, supports credentialed requests and preflight, and retains localhost origins only outside production.
- Google OAuth uses `google-auth-library`, state validation, and `/api/auth/google/callback`. The callback issues the ordinary HttpOnly session cookie and redirects to `CLIENT_ORIGIN`.
- Production session cookies use `Secure`, `HttpOnly`, and `SameSite=None`. Default `vercel.app` and `onrender.com` origins are cross-site; browser third-party-cookie restrictions may break authenticated API calls. Test the target browser. Custom frontend/backend domains under the same registrable company domain are preferable for reliable sessions.
- WebSocket upgrades use the same Express HTTP server and require the session cookie, an allowed origin, an existing user, and a valid meeting. The meeting client uses the configured `VITE_WS_URL` or derives WSS from the Render-served page.
- Graceful shutdown needs one code fix before a reliable production release: `shutdown()` calls `webSocketServer.close()` and `server.close()` without closing active WebSocket clients. The installed `ws` implementation waits for tracked clients to close before completing the WebSocket server close event. An active meeting socket can therefore delay the MongoDB disconnect until Render's shutdown deadline. Send a close frame to clients and use a bounded termination timeout before final shutdown.
- Room/presence state is process-local. Keep one Render instance until shared state is implemented. Render supports WebSocket connections on web services and recommends keepalive/reconnection handling. [Render WebSocket guide](https://render.com/docs/websocket).
- WebRTC uses Google STUN only; there is no TURN configuration. Some corporate networks will need a TURN service.
- There is no server upload or durable recording storage. Meeting recordings are downloaded in the browser, so no persistent Render disk is currently needed.

## Atlas network access

The laptop's Atlas IP entry does not authorize Render. After the Render service is created, inspect that service's **Connect > Outbound** ranges and add the applicable Render egress ranges to Atlas Network Access. Render uses region-dependent shared outbound ranges; dedicated static outbound IPs are an optional paid feature. Do not allow `0.0.0.0/0` as a workaround. [Render outbound IP guide](https://render.com/docs/outbound-ip-addresses).

Render Free services cannot send outbound SMTP on port 587, and they can spin down after 15 minutes without inbound HTTP or WebSocket messages. For the configured Gmail SMTP flow and a reliable company demonstration, select an approved paid web-service plan or change the email transport to an HTTPS API. [Render Free plan limitations](https://render.com/docs/free).

## First deployment sequence

1. Review the uncommitted `vercel-preview` changes and pin/bound the Node version. Obtain explicit approval before committing or pushing.
2. Choose the Render region based on the Atlas cluster location and choose/approve a plan. Keep the initial service at one instance.
3. Create the Render Web Service from the repository root and `vercel-preview` branch. Supply the environment variables above using rotated credentials. Do not copy `.env` to Git or Vercel.
4. Read the new service's outbound IP ranges and allow only those ranges in Atlas Network Access. Wait for the Atlas change to apply.
5. Copy the actual Render hostname into `GOOGLE_REDIRECT_URI`; add the same callback URL to the Google OAuth Web Client.
6. Set Vercel Preview `VITE_API_BASE_URL` to the Render Preview HTTPS origin. Set the Render Preview `CLIENT_ORIGIN` to the exact Vercel Preview origin. Use a separate staging backend/database where possible.
7. Confirm Render `/api/health` returns 200 and `database_ready: true`; then test Vercel Preview API/CORS, registration and OTP email, password auth, Google sign-in, logout, protected routes, WebSocket signaling, two-browser WebRTC, camera/microphone, and screen sharing.
8. Only after Preview acceptance and separate approval, prepare production variables and move the verified integration to `main`. No merge or production deployment has been done.

## Verification performed

- `npm test`: **21 passed, 0 failed**.
- `npm run build`: **passed** with Vite 6.4.5; generated `client/dist`.
- `npm ls --depth=0`: **passed**; all declared direct dependencies resolve.
- Node.js `v22.18.0`, npm `11.6.2`.
- `.env` is ignored and not tracked; no staged files. Current-file credential-pattern scan: no matches.
- Local Atlas connection and temporary CRUD test passed in the preceding verification; this does not validate a Render service.
- No live Render startup, Atlas egress from Render, production SMTP, Google callback, browser cookie, hosted WebSocket/WebRTC, or company-network TURN test was performed.

## Blockers before deploying

1. Main lacks the production integration; only `vercel-preview` has it. Local changes are uncommitted and unavailable to Render until explicitly pushed.
2. Bound/pin the Node version and fix bounded WebSocket client shutdown before a reliable production release.
3. Select Render region and plan. Free Render cannot send the configured Gmail SMTP traffic on port 587; the current Blueprint plan is omitted and will use Render's present paid default unless changed.
4. Create the service to obtain its hostname and outbound IP ranges, then update Atlas allowlist and Google OAuth redirect configuration.
5. Configure Vercel `VITE_API_BASE_URL` and the matching Render `CLIENT_ORIGIN`; validate browser cookie behavior.
6. Rotate Atlas and Gmail credentials previously disclosed before using them in hosted settings.
7. TURN is unconfigured, meeting room state is single-instance, and authenticated production WebSocket/WebRTC behavior remains untested.

No source code or hosting configuration was changed for this audit; only this checklist was added.
