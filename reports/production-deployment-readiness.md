# Meetflow Production Deployment Readiness

**Audit date:** 2026-11-15  
**Status:** Not ready for production deployment. No deployment was started.

## 1. Existing deployment configuration

The repository is a root-level Node project. `package.json` declares Node `>=20`, provides `npm start` as `node server/src/index.js`, `npm test` as `node --test server/test/*.test.js`, and `npm run build` as `vite build`. `package-lock.json` is lockfile version 3 and `npm ci` is used by the deployment configuration.

`render.yaml` currently defines:

| Render setting | Current value |
|---|---|
| Service type / name / runtime | Web / `meetflow` / Node |
| Root directory | Repository root (implicit) |
| Build command | `npm ci && npm run build` |
| Start command | `npm start` |
| Health check path | `/api/health` |
| `NODE_ENV` | `production` |
| `JWT_SECRET`, `OTP_SECRET` | Render-generated values |
| MongoDB, client origin, Google, SMTP credentials | Dashboard-provided (`sync: false`) |
| `SMTP_PORT` | `587` |

Render web services must listen on `0.0.0.0` and the service-provided `PORT`; the current backend does both. Render documents public WebSocket support on web services and routes HTTP and WebSocket traffic through the service port ([Render web services](https://render.com/docs/web-services), [Render WebSockets](https://render.com/docs/websocket)).

## 2. Problems discovered

### Frontend-to-backend routing and CORS

- The Vercel frontend uses relative same-origin API paths, including the Google link `/api/auth/google`. `client/src/main.jsx` has no configurable production API origin.
- `vercel.json` rewrites `/api/*`, `/static/*`, and `/meetings` to the Vercel `api/index.js` function. It does not route those requests to Render. Vercel supports external-origin rewrites, but the current configuration does not use one ([Vercel rewrites](https://vercel.com/docs/routing/rewrites)).
- `server/src/app.js` has no CORS middleware. A local preflight request to the auth API returned HTTP 200 but did not include `Access-Control-Allow-Origin` or `Access-Control-Allow-Credentials`. A browser calling a separate Render origin directly would reject the cross-origin auth requests.
- Session cookies are HttpOnly, use `SameSite=Lax`, and are Secure when `NODE_ENV=production`. Calls between default `*.vercel.app` and `*.onrender.com` hosts are cross-site. Use frontend and backend custom domains under the same registrable company domain, and configure exact-origin credentialed CORS, or settle on another reviewed session/proxy design.
- The meeting page's API helper in `app/static/app.js` does not set `credentials: "include"`; the React auth helper does. This also needs to be addressed if the meeting page directly calls a separate API origin.

### Configuration validation and error handling

- `server/src/config.js` validates that `JWT_SECRET` and `OTP_SECRET` are at least 32 characters and different only by convention; it checks that `MONGODB_URI` is nonempty.
- `PORT` is converted with `Number(...)` but is not validated. `CLIENT_ORIGIN` is not validated and falls back to a Vercel system URL or local `http://127.0.0.1:5173`; Render does not normally provide Vercel's system URL variables, so a missing production `CLIENT_ORIGIN` can send OAuth/password-reset redirects to localhost.
- SMTP configuration is checked only when an email operation runs. The service can start and pass health checks without functioning email OTP. Google OAuth is also optional at startup; the login route then redirects with a `google_not_configured` error.
- Client responses use generic error messages, but the backend logs raw errors in startup, request, and WebSocket failure handlers. No URI is deliberately logged, but raw driver errors should be reviewed/sanitized before production so diagnostics cannot disclose connection details.

### MongoDB and health

- `server/src/index.js` awaits `connectToDatabase()` before listening. A failed initial connection therefore prevents Render's health check from succeeding; the process logs the error and sets a failing exit code.
- `server/src/database.js` shares an in-flight connection promise and awaits `User.init()` and `Meeting.init()`. The OTP and password-reset models declare indexes, but their `.init()` calls are not explicitly awaited; they rely on Mongoose automatic index initialization.
- `GET /api/health` returns a small JSON response without secrets. I tested the Express route locally: HTTP 200, with no secret-named response fields. The route reports `database: "mongodb"` statically and does not re-check Mongoose readiness after startup, so it is not a database liveness check if the connection drops later.
- No Render service or production MongoDB connection was tested. Do not interpret the local route result as a successful Render or Atlas health check.

### Google OAuth

- The implementation uses `google-auth-library`. The login route is `GET /api/auth/google`; the callback is `GET /api/auth/google/callback`.
- For direct Render API routing, set `GOOGLE_REDIRECT_URI` to `https://<actual-render-service-domain>/api/auth/google/callback` and register that exact URI in Google Cloud Console. This server-side OAuth flow does not load Google's JavaScript SDK, so an authorized JavaScript origin is not used by the current implementation; if one is configured or a client SDK is added later, it should be the final frontend origin. `CLIENT_ORIGIN` must be that frontend origin so successful callbacks return users to the frontend.
- The Vercel frontend currently starts Google sign-in using a relative `/api/auth/google` URL. It will hit Vercel's function until the frontend route or Vercel rewrite is changed. No Render domain or final frontend domain was supplied, so no callback URL has been guessed.

### WebSocket, WebRTC, and scaling

- The persistent server in `server/src/index.js` creates the WebSocket server, authenticates the session cookie and `Origin`, and accepts `/ws/:meetingCode/:participantId`. It relays WebRTC `offer`, `answer`, and ICE messages.
- The meeting client constructs its socket URL from `location.host`. If the meeting page is opened on the Vercel domain, it tries to connect to Vercel rather than Render. The current Vercel `api/index.js` exports only the Express app and does not attach the WebSocket server from `server/src/index.js`.
- WebSocket room membership is stored in a process-local `Map`. This works only while participants for a room reach the same process. Render distributes inbound connections among instances, so horizontal scaling needs shared coordination/pub-sub or a single backend instance. This is an inference from the in-memory room map and Render's documented instance routing behavior.
- WebRTC uses a Google STUN server but has no TURN server configured. Calls may fail on restrictive corporate NAT/firewall networks; a TURN service and company-network testing may be required.
- WebSocket signaling, peer media, camera/microphone permissions, and screen sharing were not tested against a hosted service or in a browser.

### Files and uploads

- No backend upload route or upload/storage dependency was found. Meeting recordings are assembled as a browser `Blob` and downloaded to the participant's device. Meeting notes and meeting data are stored in MongoDB.
- There is no current server-side upload path depending on Render's ephemeral filesystem. If persistent uploads are added later, use object storage or another durable service rather than local service disk.

### Git and secrets

- Root `.env` is ignored and not tracked. No exact `.env` path appears in Git history; `.env.example` is the only tracked environment file and contains example placeholders.
- The current HEAD scan found no high-confidence credential patterns. No tracked `node_modules`, Python virtual environment/cache, or SQLite database path was found in the current tree.
- The working Git remotes include the private `origin` and a separate public `public-upstream`. The earlier GitHub deployment report records that the public upstream contains historical SQLite data and is not administered by the current GitHub account. Keep production credentials and user data away from that remote; ask its owner to restrict access if that repository should no longer be public.
- MongoDB and Gmail credentials were previously shared in this conversation. Rotate them before configuring production. No values were read into or written to this report.

## 3. Changes made

Only this readiness report was added. No application source, deployment configuration, environment file, or database was changed. CORS/API routing, cookie behavior, and the WebSocket URL need to be handled together after the final frontend/backend domains and routing approach are selected; changing only one of these would leave production authentication or meetings incomplete.

## 4. Exact Render settings required

Use the repository root as the Render service root and configure:

| Setting | Required configuration |
|---|---|
| Service type | Web Service |
| Runtime | Node |
| Node version | Pin a maintained Node 22 release (local verification used Node `v22.18.0`; package requires `>=20`). |
| Build command | `npm ci && npm run build` |
| Start command | `npm start` |
| Health check | `/api/health` |
| Port/host | Let Render provide `PORT`; server binds `0.0.0.0`. Do not hardcode `8000`. |
| `NODE_ENV` | `production` |
| `CLIENT_ORIGIN` | Exact final Vercel frontend origin, scheme and hostname only. |
| MongoDB | Fresh Atlas `MONGODB_URI`; allow only the required Render egress path in Atlas. |
| Session/OTP signing | Separate random `JWT_SECRET` and `OTP_SECRET`, each at least 32 characters. |
| Email | Gmail or approved SMTP host, port 587, credentials, and sender. |
| Google OAuth | Client ID/secret and explicit Render callback URL; register the exact callback in Google Cloud. |
| WebSocket scaling | Keep one instance until room state is shared across instances. |

These values should be entered in Render's environment settings or secret store, not committed. `render.yaml` already defines the build/start/health commands and most backend variable names. `PORT` is supplied by Render.

## 5. Required environment variable names only

Backend variables declared or consumed by this application:

`NODE_ENV`, `PORT`, `CLIENT_ORIGIN`, `MONGODB_URI`, `JWT_SECRET`, `OTP_SECRET`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`.

The current frontend has no API-base variable. If direct browser-to-Render routing is chosen, a nonsecret Vite setting such as `VITE_API_BASE_URL` must be implemented and configured; it does not exist in the repository today. Do not put backend secrets in any `VITE_*` variable.

## 6. Remaining blockers

1. Choose the canonical frontend/backend domains and the API routing design. Update Vercel rewrites or frontend API URLs, add exact-origin credentialed CORS, and ensure auth cookies work with the chosen sites.
2. Route Google sign-in and callback through the backend consistently; register the real Render callback URL only after the service URL is known.
3. Update the meeting client to connect WebSocket signaling to the persistent backend, and decide whether the deployment will remain single-instance or add shared room coordination.
4. Configure rotated Atlas and SMTP credentials in Render. Confirm Atlas network access without opening the cluster broadly.
5. Add TURN if company network tests show direct WebRTC paths are insufficient.
6. Test a real Render health endpoint, database read/write, SMTP delivery, Google OAuth, session/logout, WebSocket signaling, and WebRTC in a browser. None of those hosted workflows has been verified.
7. Address the separate public legacy remote/history described above before using production data.

## 7. Actual verification results

| Check | Result |
|---|---|
| Node / npm | Node `v22.18.0`; npm `11.6.2`. |
| Dependency tree | `npm ls --depth=0` succeeded; installed dependencies satisfy the manifest. |
| Existing tests | `npm test`: **11 passed, 0 failed**. Tests use mocked models/OAuth and do not prove live provider or database connectivity. |
| Production build | `npm run build`: passed with Vite 6.4.5; output generated under `client/dist`. |
| Backend syntax | `node --check server/src/index.js` and `node --check api/index.js`: passed. |
| Render port/start inspection | `npm start` resolves to `node server/src/index.js`; code uses `PORT` and `0.0.0.0`. Static inspection only; the service was not started against Atlas. |
| Local health route | Local ephemeral Express server returned HTTP 200 and a response without secret fields. No database connection was made by this isolated route check. |
| CORS preflight | Local preflight returned HTTP 200 with no allow-origin or allow-credentials headers. Direct cross-origin browser API calls are not ready. |
| MongoDB / SMTP / OAuth | Not tested against production services. |
| WebSocket / WebRTC / browser media | Not tested against a hosted service or in a browser. |
| Deployment | Not performed, as requested. |
