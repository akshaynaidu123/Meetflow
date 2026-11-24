# Meetflow Vercel Preview Stability Audit

**Audit date:** 2026-11-20
**Branch:** `vercel-preview`
**Status:** Local fixes and regression tests are complete. No Git push, Vercel/Render setting change, or deployment was performed.

## Confirmed findings

1. **Missing Preview API configuration could produce a navigation loop.** `vercel.json:5-10` intentionally rewrites all paths to the React SPA, including `/api/*`. `client/src/main.jsx:13-21,450-475` requests `/api/auth/me` and redirects after a successful response. When a Vercel build has no `VITE_API_BASE_URL`, that request could hit the SPA fallback, receive HTML with HTTP 200, parse it as `{}`, and be treated as a valid session; on `/meetings` it could replace the document with `/meetings` again. The Preview build environment was previously checked from the Vercel CLI and had no configured Preview variables. The SPA fallback itself is needed for page refreshes; it must not be used as an API. The existing build-time guard is in `vite.config.js:8-10` and `shared/runtime-config.js:29-37`.

2. **Render does not currently grant CORS access to the Preview origin.** A live unauthenticated `GET https://meetflow-ueqh.onrender.com/api/auth/me` with the Preview `Origin` returned HTTP 401 and no `Access-Control-Allow-Origin` header. The 401 is expected without a session; the absent CORS header means browser JavaScript cannot read the response. Existing CORS allowed the single `CLIENT_ORIGIN` and local development origins only (`server/src/cors.js:29-33`); exact configured origins are now parsed in `server/src/config.js:61-85` and used in `server/src/index.js:35-47` for WebSocket authorization.

3. **The OAuth callback previously returned only to the primary frontend.** Google initiation and callback are in `server/src/auth.js:229-306`; the callback always redirected to `config.clientOrigin`, so Preview login would finish on the primary frontend. OAuth state validation was already present and remains in place; the callback now uses a return origin only after validating the transient cookie against the exact allowlist.

4. **The session identity response was cacheable.** `/api/auth/me` did not explicitly disable caching (`server/src/auth.js:355`). The observed 304s are cache revalidation responses, not evidence of HTTP 500; however, a session check should not be reused or revalidated as cached identity state.

5. **The current Preview URL is behind Vercel deployment protection.** A live request to `/meetings` returned HTTP 302 to `vercel.com` SSO. This prevents unauthenticated inspection of the deployed page and is separate from the application redirect behavior. The owner must open the Preview through the authorized Vercel session to perform browser checks.

6. **WebSocket retry code does not cause document reloads.** `app/static/app.js:4,369-418` caps reconnects at eight attempts and uses exponential backoff capped at 30 seconds. Its handlers do not reload or replace the page. The WebSocket origin check at `server/src/index.js:35-47` now uses the same exact configured frontend origin list as CORS.

7. **`feedback.js` is not referenced in the repository.** A source search excluding dependencies, generated output, and `.env` found no project reference. I did not alter browser extensions, DevTools tooling, or other injected scripts.

## Changes made

- `shared/runtime-config.js:78-90` adds `apiUrlForPage()`. It preserves relative URLs for local Vite proxy use, sends configured requests to the backend origin, and refuses same-origin API fallback on `*.vercel.app` when `VITE_API_BASE_URL` is missing or not HTTPS.
- `shared/api-response.js:1-32` strictly parses JSON API responses. A successful HTML SPA page can no longer be treated as an authenticated empty session; HTTP errors retain their status and server detail.
- `client/src/main.jsx:13-22,145-155,414-445` uses the guarded API URL and strict response parser, requests `/api/auth/me` with `cache: "no-store"`, and displays transient session-check failures instead of redirecting away from `/welcome`. Google login sends the current frontend origin to the backend as a return-origin request; the UI disables the link when its Vercel API base is missing.
- `server/src/auth.js:229-306,355-359` marks `/api/auth/me` as `Cache-Control: no-store`. Google OAuth stores the requested return origin in a short-lived HttpOnly cookie and uses it only if it exactly matches the backend allowlist. OAuth state validation and normal session-cookie issuance are unchanged.
- `server/src/config.js:61-85,132-138` parses optional comma-separated `CLIENT_ORIGINS`, validates every entry as an exact HTTP(S) origin, rejects wildcards, and requires HTTPS in production. It retains `CLIENT_ORIGIN` as the primary callback destination and includes loopback origins only outside production.
- `server/src/cors.js:29-73` and `server/src/index.js:35-47` use the exact origin list for credentialed CORS and WebSocket upgrades. Arbitrary or lookalike domains remain rejected.
- `.env.example`, `render.yaml`, and `README.md` document `CLIENT_ORIGINS` and the Preview configuration. `vercel.json` was left unchanged because its catch-all is the SPA route fallback required for client-side page refreshes.
- `server/test/production-integration.test.js` and `server/test/auth.test.js` cover Vercel API URL selection, HTML/304 handling, exact-origin CORS, OAuth return-origin allowlisting, and non-cacheable session checks.

`/.env` was not read or changed. It remains untracked and ignored by the repository's `.gitignore` rule; `git ls-files` confirms it is not tracked.

## Required hosting configuration

These values must be configured by the owner before the Preview can use the changed code. They were not set through the hosting dashboards in this task.

| Platform / environment | Variable | Value |
|---|---|---|
| Vercel Preview | `VITE_API_BASE_URL` | `https://meetflow-ueqh.onrender.com` |
| Render | `CLIENT_ORIGIN` | Keep the existing primary Production frontend origin (`https://meetflow-eta-indol.vercel.app`). |
| Render | `CLIENT_ORIGINS` | `https://meetflow-o2k56zda9-akshaynaidu123s-projects.vercel.app` |

`CLIENT_ORIGINS` accepts comma-separated exact origins with no wildcard. If Vercel assigns a different Preview hostname, add that exact hostname. A deployment-specific Preview hostname may therefore require an allowlist update.

The Google OAuth backend callback URI remains:

`https://meetflow-ueqh.onrender.com/api/auth/google/callback`

No Google Cloud Console change is needed for the return-origin handling; the callback URI remains the backend URI. Existing production `GOOGLE_REDIRECT_URI` must continue to match it exactly.

## Cookie and browser limitations

The session cookie configuration in `server/src/auth.js:33-41` remains `HttpOnly`, `Secure`, and `SameSite=None` in production, and frontend API calls use `credentials: "include"` in `client/src/main.jsx:14-20`. Those settings are necessary for the existing cross-origin arrangement, but they cannot override a browser's third-party-cookie restrictions. `vercel.app` and `onrender.com` are cross-site; browser privacy settings or extensions can prevent the Render session cookie from being sent on frontend API calls. See [MDN's third-party cookie guide](https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/Third-party_cookies) and [CORS credential guidance](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS). A first-party custom-domain arrangement under the same registrable domain is the durable infrastructure option if the target browser blocks these cookies.

## Verification results

- `npm test` — **26 passed, 0 failed**.
- `npm run build` — **passed** with Vite 6.4.5; generated `client/dist/index.html` and two static assets.
- `git diff --check` — **passed**; Git emitted only an existing LF-to-CRLF notice for an unrelated MongoDB report.
- `.env` check — ignored by `.gitignore`, untracked, not read, not modified.
- Live Render `/api/health` — **HTTP 200**, health `ok`, database `mongodb`.
- Live Render `/api/auth/me` from the Preview origin — **HTTP 401** without a session and no CORS allow-origin header in the deployed version. This confirms the current Render deployment still needs the code and exact-origin configuration.
- Live Preview `/meetings` — **HTTP 302** to Vercel SSO. Browser sign-in, Google flow, cookies, meeting page, WebSocket/WebRTC, and console behavior could not be verified against the protected Preview deployment in this audit.
- No credentials were printed or added to source or documentation.

## Remaining steps

1. Configure the Vercel Preview `VITE_API_BASE_URL` and Render `CLIENT_ORIGINS` values above.
2. Review and approve the local changes, then push/deploy through the normal Preview workflow. No push or deployment was performed here.
3. Open the protected Preview in Chrome and verify `/meetings`, `/api/auth/me`, registration/login, Google OAuth return to Preview, and meeting signaling. Confirm the `/api/auth/me` response is JSON with `Cache-Control: no-store` and CORS reflects the exact Preview origin.
4. If sign-in still fails only in a browser that blocks third-party cookies, use same-site custom frontend/backend domains or the browser's authorized cookie policy; do not weaken cookie or CORS security.
