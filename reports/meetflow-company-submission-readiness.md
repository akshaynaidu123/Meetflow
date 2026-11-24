# Meetflow Company Submission Readiness

**Audit date:** 2026-11-24
**Branch / base commit:** `vercel-preview` / `08dc675` (`fix: production OAuth routing and authentication configuration`)
**Worktree at start:** clean. This audit made local uncommitted changes only.
**External actions:** no push, merge, deployment, hosting configuration change, credential rotation, email send, OAuth account login, or production database write was performed.

## A. Executive summary

The local `vercel-preview` code builds and all **40 automated tests pass**. The production-mode Vite build embeds the Render API origin. Render currently responds with a healthy MongoDB status, and its OAuth initiation redirects to Google with the correct production callback.

The public Vercel Production deployment is still built from the older `main` branch commit `bd7f399`. Its JavaScript sends Google login to a relative Vercel `/api/auth/google` route, and that route currently returns HTTP 500. The Vercel Production environment listing contains `VITE_API_BASE_URL` but does not list the backend settings the old Vercel function requires. This is the confirmed deployment defect. The actual function stack trace was not available, but the old function imports the backend config before its database error handler can run; missing required values at module initialization explain the invocation failure.

Email delivery is now configurable through an optional Resend HTTPS adapter, because Render Free blocks outbound SMTP ports. The adapter has mock tests, but no provider account, verified sender domain, API key, or live email was configured or tested. Google browser login, actual email receipt, MongoDB CRUD, and two-browser meeting media remain unverified.

**Verdict: NOT READY for a live company demonstration.** Production Google login is broken, compromised credentials still need rotation, the historical Safe Browsing warning is unresolved, and complete browser/email/meeting flows have not been verified. No code has been pushed or deployed.

## B. Architecture and root causes

### Architecture map

| Component | Active implementation |
|---|---|
| Vercel frontend | React/Vite entry `client/src/main.jsx`; `npm run build`; output `client/dist`. Current `vercel.json` serves the SPA fallback and does not route APIs to a Vercel function. |
| Render backend | Express app `server/src/app.js`, started by `server/src/index.js` using `npm start`; binds Render's `PORT` on `0.0.0.0`. It serves API routes, the `/meetings` page, meeting assets, and WebSocket signaling. |
| Database | MongoDB Atlas through Mongoose in `server/src/database.js`; `server/src/models.js` initializes User, OTP, password-reset, and Meeting models/indexes. |
| Auth | Email/OTP and password routes plus Google OAuth in `server/src/auth.js`; OAuth uses `google-auth-library`, validates state, looks up/creates users, and issues the normal Meetflow session cookie. |
| Meetings | Static meeting client in `app/static/`; REST and authenticated WebSocket signaling run on Express. Browser WebRTC is peer-to-peer. |
| Legacy app | `app/main.py` is the separate older FastAPI/SQLite application. It is not the React frontend or primary backend entry point. |

### Confirmed Vercel 500 cause

1. Vercel CLI deployment metadata identifies the latest Production deployment as `meetflow-4lsmg10mz-akshaynaidu123s-projects.vercel.app`, branch `main`, commit `bd7f3990bd87f3867bf1c97967196d4384b23923` (`READY`). The public Production alias is `https://meetflow-eta-indol.vercel.app`.
2. The latest Preview is `https://meetflow-lh99wgkw3-akshaynaidu123s-projects.vercel.app`, branch `vercel-preview`, commit `08dc675048a3d1b3184525cb4ddb228a5d5a4ffb` (`READY`). A browser request to that deployment receives Vercel SSO (HTTP 302), so it was not bypassed.
3. The live Production page returned HTTP 200, but its single JavaScript asset contains no Render origin and uses the relative `/api/auth/google` route. A live request to that route returned HTTP 500.
4. At `main@bd7f399`, `vercel.json` rewrites `/api/:path*` to a Vercel function, `api/index.js`. The old frontend has `href="/api/auth/google"`. That function statically imports `server/src/app.js` and `server/src/database.js`; backend config is evaluated during import. The old `server/src/config.js` requires `JWT_SECRET`, `OTP_SECRET`, and `MONGODB_URI` at startup. The Vercel Production environment listing did not list those names, nor Google OAuth settings. The function's `try/catch` only wraps database connection inside the handler, after static module imports. The missing required environment configuration therefore causes a function initialization/invocation failure before that catch can return a controlled response.
5. `VITE_API_BASE_URL` is listed in Vercel Production, but the deployed `main` frontend does not use it. Its presence cannot redirect the old Google button to Render.
6. On the current `vercel-preview` branch, `client/src/main.jsx` calls `googleAuthUrl(apiBaseUrl, location.origin)`. `shared/runtime-config.js` requires a public HTTPS API origin on Vercel and constructs the Render OAuth initiation URL. A Vercel-mode local build with the Render origin was inspected: the Render origin is present, while the local API origin and relative Google route are absent.
7. The root `.env` contains local-development values and is ignored/untracked. Its local callback `http://127.0.0.1:5173/api/auth/google/callback` is consistent with the Vite `/api` proxy. If Google Cloud has only the production callback, that local login will receive `redirect_uri_mismatch`; local auth requires adding that local callback as an additional authorized redirect URI. Do not use the local callback for production.

The production Vercel function's stack trace was not available. The stale function route, absent backend environment names, import-time validation path, and observed HTTP 500 provide the root-cause evidence; no claim is made about a more specific runtime exception line from unavailable Vercel logs.

### OAuth, sessions, and security behavior

- Current frontend URL selection: [client/src/main.jsx](../client/src/main.jsx:145) and [shared/runtime-config.js](../shared/runtime-config.js:48).
- Backend callback validation: [server/src/config.js](../server/src/config.js:100); initiation and callback handlers: [server/src/auth.js](../server/src/auth.js:229) and [server/src/auth.js](../server/src/auth.js:245).
- Production callback confirmed by a live, non-following Render HTTP request: **`https://meetflow-ueqh.onrender.com/api/auth/google/callback`**. This is the exact Google Cloud Console Authorized redirect URI.
- OAuth state is generated and checked with an HttpOnly transient cookie. The callback finds or creates a verified Google account and sets the ordinary session.
- Production session cookies are `HttpOnly`, `Secure`, `SameSite=None`; local cookies use `SameSite=Lax`. API fetch includes credentials and CORS uses exact allowed origins with credentials.
- The unauthenticated live `/api/auth/me` check returned expected HTTP 401 with `Cache-Control: no-store` and `Access-Control-Allow-Origin: https://meetflow-eta-indol.vercel.app`.
- `SameSite=None; Secure` does not override browser third-party-cookie restrictions. `vercel.app` and `onrender.com` are cross-site; a browser may block the session cookie. If observed, use owned custom domains such as `app.<owned-domain>` and `api.<owned-domain>` under the same registrable site, then configure both hosting platforms, DNS, exact CORS origins, and Google redirect URI. Do not weaken cookie or browser security to work around this.

## C. Changes made in this audit

- `server/src/email-api.js`: added a native-fetch Resend HTTPS sender with a fixed HTTPS endpoint, request timeout, and sanitized provider/network errors. No new dependency or secret was added.
- `server/src/delivery.js`: retained Nodemailer SMTP and routes OTP, password-reset, and explicitly authorized test email through the configured provider. A provider failure remains an error; OTP challenges are still removed after delivery failure and OTP verification remains mandatory.
- `server/src/config.js`: added `EMAIL_PROVIDER` selection (`smtp` default or `resend`) and startup validation for the Resend settings when selected.
- `server/scripts/verify-email.js` and `package.json`: added an opt-in email check. It sends nothing by default; one test message requires `EMAIL_TEST_TO` and `--send-test-email`. For Resend, the no-send check only confirms settings are present; it does not claim API-key validity or delivery.
- `server/scripts/verify-smtp.js`: clarified the authorized test-recipient message and documented the preferred `EMAIL_TEST_TO` name while preserving `SMTP_TEST_TO` compatibility.
- `.env.example`, `render.yaml`, and `README.md`: documented the optional provider and server-side settings. The root `.env` was not read into output, overwritten, or modified.
- `server/test/email-api.test.js`, `server/test/email-config.test.js`, `server/test/email-delivery.test.js`: added mocked API, failure-sanitization, missing-settings, OTP/reset routing, and explicit test-recipient coverage.
- No package dependency or `package-lock.json` change was needed.
- Existing Google/API integration fixes on `vercel-preview` were not rewritten in this audit; current local source already uses the configured Render URL. The outstanding Production problem requires a reviewed deployment of the correct branch, not a new OAuth fallback.

## D. Test and live-check results

| Check | Result |
|---|---|
| `npm test` | **PASS — 40 passed, 0 failed, 0 skipped.** Includes password login/rejection, OTP registration/verification/limits, mocked new/existing Google account flows, session state, API URL selection, CORS, WebSocket signaling, ICE queue, shutdown, and mocked Resend delivery. The `OTP delivery failed: Error` line is expected from a mocked provider-failure test. |
| `npm run build` | **PASS.** Vite 6.4.5 transformed 2,074 modules and wrote `client/dist`. |
| Vercel-mode build with `VERCEL=1` and `VITE_API_BASE_URL=https://meetflow-ueqh.onrender.com` | **PASS.** Bundle inspection found the Render origin; no `127.0.0.1:5173`, `localhost:8000`, or relative Google route. Environment values were supplied only to the build process. |
| `npm ls --depth=0` | **PASS.** All declared top-level dependencies are installed. |
| `npm audit` | **PASS — 0 known vulnerabilities.** |
| `python -m pytest -q` | **NOT RUN.** `app/main.py` is the separate legacy FastAPI app; this audit targeted the active MERN implementation and did not install or mix legacy Python dependencies. |
| `git diff --check` | **PASS.** Git printed working-copy LF-to-CRLF conversion notices for `server/src/delivery.js` and this report, but no whitespace errors. |
| Secret-format scan | **PASS for scanned patterns.** Scanned 76 tracked and nonignored untracked files (excluding `.env`, build output, dependencies, and Vercel metadata); no high-confidence MongoDB credential URI, Google secret/key, Resend key, or PEM private-key pattern matched. This is not a full secret-history audit. |
| `.env` Git check | **PASS.** `.gitignore` ignores `.env`; root `.env` is not tracked. |
| Render `/api/health` | **PASS live, read-only.** HTTP 200, `status=ok`, `database=mongodb`, `database_ready=true`. This proves readiness at probe time, not CRUD correctness. |
| Render `/api/auth/google` | **PASS initiation only.** HTTP 302 to Google; parsed callback was exactly `https://meetflow-ueqh.onrender.com/api/auth/google/callback`. The redirect was not followed and OAuth state was not printed. |
| Render `/api/auth/me` | **PASS expected unauthenticated behavior.** HTTP 401; exact production Origin was allowed; response was no-store. |
| Public Vercel Production | **FAIL integration.** Frontend page HTTP 200, but bundle is stale (no Render origin, relative Google route); `/api/auth/google` returns HTTP 500. |
| Latest Vercel Preview | **BLOCKED for browser verification.** Deployment is Ready but redirects to Vercel SSO. No protection bypass was attempted. |
| Live Google callback/session | **UNVERIFIED.** Only initiation is live-tested; account callback and browser cookie persistence were not attempted. |
| Live SMTP/Resend delivery | **UNVERIFIED.** No email was sent. Mock tests do not establish provider acceptance or inbox receipt. |
| MongoDB CRUD | **UNVERIFIED live.** No production database write was performed. |
| Live WebSocket/WebRTC | **UNVERIFIED.** WebSocket protocol behavior has unit tests; no authenticated live room or two-browser media test was run. |

## E. Feature verification matrix

| Feature | Status | Evidence and limit |
|---|---|---|
| Current local frontend | **PASS** | Production builds successfully; generated hosted-mode bundle targets Render. |
| Public Production frontend/API integration | **FAIL** | Public UI is `main@bd7f399`; it still uses Vercel `/api`, which returns 500. |
| Vercel Preview | **BLOCKED** | Current Ready Preview is behind SSO; no browser authentication test. |
| Express backend and health | **PASS** | Live Render health 200 and MongoDB-ready flag true; actual Render deployed commit/branch was not independently available from service logs. |
| Google sign-in URL construction | **PASS in current code/build** | Unit test and hosted-mode bundle inspection target Render. Production alias still serves old code. |
| Google OAuth callback/new and existing users | **PASS mocked; UNVERIFIED live** | Tests cover OAuth state, allowlisted return origin, account creation/lookup, and normal session issuance. No real Google callback. |
| Password login/logout/session | **PASS in tests; UNVERIFIED in browser** | Tests cover correct/incorrect credentials, signed session expiry, `/me` 401, and logout/session cookie behavior; browser cookies not tested. |
| Email registration/OTP/reset | **PASS in mocked tests; BLOCKED live configuration** | OTP expiry, attempts, duplicate registration, delivery failure, verification-before-create, and reset are tested. Real provider remains unconfigured/unverified for Render. |
| MongoDB | **PASS readiness; UNVERIFIED CRUD** | Live health reports connected/readied; do not treat it as a live create/update test. |
| Meeting pages/API | **PASS route/security tests; UNVERIFIED live CRUD** | Protected meeting API behavior is tested. No live meeting record created or joined. |
| WebSocket signaling | **PASS unit tests; UNVERIFIED live** | Mock/local tests cover joins, targeted offers/answers/ICE relays, sanitized chat, participant cap, cleanup, and reconnect bounds. |
| WebRTC camera/microphone/screen share | **UNVERIFIED** | No real browser/device or two-peer test. STUN is configured; no TURN server is configured. Calls may fail across restrictive NAT/firewalls. |
| Meeting scale | **UNVERIFIED** | A 100-participant signaling admission limit is not a media capacity test; peer-to-peer mesh is not suitable for 100 simultaneous video streams. |
| Recording/file persistence | **LIMITED** | Recording uses browser `MediaRecorder` and downloads locally; no durable server-side upload/storage path was found. |
| Safe Browsing | **UNVERIFIED — high priority** | Historical Chrome Dangerous Site warning has not been cleared. Check the [Google Safe Browsing site-status tool](https://transparencyreport.google.com/safe-browsing/search) and Search Console Security Issues; do not bypass warnings. |

## F. Manual deployment and environment configuration

### Vercel — frontend only

| Setting | Required value |
|---|---|
| Project | `meetflow` (linked local project); confirm repository is `akshaynaidu123/Meetflow` in dashboard. |
| Framework/build | Vite; `npm ci`; `npm run build`; output `client/dist`. Current Vercel config contains SPA fallback only. |
| Root directory | Repository root for the current `vercel.json` build/output configuration. Confirm the dashboard has not overridden it. |
| Production branch | Currently `main`; the new code is on `vercel-preview`. Do not promote until Preview acceptance. |
| `VITE_API_BASE_URL` | Preview and Production: `https://meetflow-ueqh.onrender.com` (origin only; no path). This is public, not a secret. |
| Secrets | **None.** Never put MongoDB, JWT, OTP, SMTP, or Google client secret values in Vite variables. |

Current public Production is still `main@bd7f399`. The Preview commit `08dc675` is Ready but protected by SSO. After approval, push the reviewed branch, verify the newly generated Preview, then merge/promote through the normal reviewed workflow. Do not attempt production login against the current Vercel route.

### Render — persistent backend

`render.yaml` describes a root-directory Node web service: build `npm ci && npm run build`, start `npm start`, health check `/api/health`. `server/src/index.js` listens on Render's `PORT` and `0.0.0.0`. Confirm the actual dashboard service uses this repository and intended reviewed commit.

Required names (values belong only in Render's environment UI):

`NODE_ENV`, `PORT` (Render-provided), `MONGODB_URI`, `JWT_SECRET`, `OTP_SECRET`, `CLIENT_ORIGIN`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`.

Optional exact Preview origins and meeting/email configuration:

`CLIENT_ORIGINS`, `VITE_WS_URL`, `EMAIL_PROVIDER`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `RESEND_API_KEY`, `RESEND_FROM`, `EMAIL_TEST_TO` (legacy `SMTP_TEST_TO` remains accepted for an authorized test recipient).

Use `CLIENT_ORIGIN=https://meetflow-eta-indol.vercel.app`; add only the exact current Preview origin to `CLIENT_ORIGINS` if it must authenticate. Do not add wildcard Vercel origins. For Render Free email, first verify a sender domain with the email provider, then set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `RESEND_FROM`. Alternatively, use an SMTP-capable Render plan. Render documents that Free web services cannot send outbound SMTP on ports 25, 465, or 587: [Render Free limitations](https://render.com/docs/free). Resend's HTTPS email API is documented at [Resend Email API](https://resend.com/features/email-api).

The Resend adapter was tested only with mocked requests. To send one real test email after configuration, set `EMAIL_TEST_TO` to an address you control and run `npm run verify:email -- --send-test-email` from a trusted local shell or authorized service environment. Do not paste credentials, OTPs, or provider responses into chat or reports. Confirm actual inbox receipt manually before enabling the registration demo.

### Google Cloud Console

Add this exact Authorized redirect URI for the Web OAuth client:

`https://meetflow-ueqh.onrender.com/api/auth/google/callback`

The production callback is on Render, not Vercel. For local login only, also authorize `http://127.0.0.1:5173/api/auth/google/callback`. Keep the production and local callbacks separate. This backend uses server-side OAuth; it does not need a browser-exposed client secret. The actual client ID and client secret must remain backend-only.

## G. Security findings and required remediation

1. **Critical before demonstration — credentials were previously exposed.** Treat the MongoDB database password, Google OAuth client secret, Gmail app password, `JWT_SECRET`, and `OTP_SECRET` as compromised. Rotate each through its owner account and update only the backend environment. Rotation was not performed here. JWT rotation invalidates existing sessions; OTP rotation invalidates pending codes. Do not reuse exposed values.
2. **High — Chrome Safe Browsing warning unresolved.** Use the Google site-status report and the verified owner's Search Console Security Issues page. Remediate any listing and request review; allow for Google's review/update delay. Never ask a reviewer to bypass the warning. Google's owner guidance: [Why a site is labelled dangerous](https://support.google.com/webmasters/answer/6347750?hl=en).
3. **Medium — cross-site session cookie policy.** Code uses secure, HttpOnly cookies, exact-origin credentialed CORS, and no-store session responses. Browser third-party-cookie policies can still block `vercel.app` to `onrender.com` cookies. Validate in a normal supported browser; if blocked, move frontend/API to subdomains of a domain you own rather than weakening cookie flags.
4. **Medium — email is not live-configured for Render Free.** SMTP ports are blocked by the plan. The optional HTTPS adapter does not become operational until a provider key and verified sender are configured and a real test is received.
5. **Medium — meeting network coverage.** No TURN infrastructure is configured. STUN-only WebRTC may fail on restrictive NATs. A larger production meeting service would need TURN and likely an SFU; the existing 100-person signaling limit does not prove production media capacity.
6. **Repository scan.** `.env` is ignored and untracked. The limited high-confidence credential-format scan found no matches in current tracked/nonignored files; this does not clear Git history or undo prior external disclosure. No history rewrite was performed.

## H. Company demo checklist, commands, and rollback

### Before the demo

- [ ] Rotate the compromised credentials listed above and set fresh values only in Render.
- [ ] Keep Vercel Production on `main` until a reviewed Preview passes; do not use its current Google login route.
- [ ] Configure Vercel Preview `VITE_API_BASE_URL` and Render's exact Preview CORS origin.
- [ ] Configure/confirm the Render service branch and reviewed commit; confirm `/api/health` after any approved deploy.
- [ ] Configure the Google callback URI above; authorize the local callback only if testing local OAuth.
- [ ] Resolve Safe Browsing status before inviting company reviewers.
- [ ] Select SMTP-capable hosting or configure Resend and receive one test email at an explicitly controlled address.
- [ ] In a normal browser, verify Google new/existing account sign-in, `/api/auth/me` persistence after refresh, logout, email registration + OTP, password login, and protected routes. Use an approved test account; creating a production user is a production data write.
- [ ] With two authorized browsers/devices, test meeting create/join/leave/rejoin, permissions, WebSocket, offer/answer/ICE, chat, screen share, and disconnect cleanup. Test across separate networks before relying on calls without TURN.

### Approval-gated Preview commands

These commands are supplied for review only and have **not** been run. Stage only the listed intended files after approval:

```powershell
git status --short
git add .env.example README.md package.json render.yaml server/src/config.js server/src/delivery.js server/src/email-api.js server/scripts/verify-email.js server/scripts/verify-smtp.js server/test/email-api.test.js server/test/email-config.test.js server/test/email-delivery.test.js reports/meetflow-company-submission-readiness.md
git diff --cached --check
git diff --cached --stat
git diff --cached
git commit -m "Add HTTPS email delivery for Render Free"
git push origin vercel-preview
```

After that approved push, wait for Vercel Preview Ready, verify its commit is the reviewed commit, and complete the browser checklist above. Do not merge or promote Production until those acceptance checks pass. Any Render deploy, Git merge, production deploy, or dashboard update still requires separate explicit approval.

### Rollback

- For a failed Preview, leave `main` untouched and roll back or discard that Preview deployment.
- If a later approved Production promotion fails smoke tests, use Vercel's deployment rollback to the most recent deployment that passed the same acceptance checks. Do **not** blindly roll back to the currently confirmed-broken `main@bd7f399` OAuth behavior.
- If an approved Render deploy fails health or OAuth initiation, use Render's rollback to the last service deployment that passed health and callback checks. This patch adds no database migration; do not reset collections or alter user records.

## I. Final verdict

**NOT READY for a company demonstration today.** Local code and automated checks are healthy, and the live Render API/DB readiness plus OAuth initiation are good. The public Vercel Production app still routes Google login to a failing legacy function. Credential rotation, Safe Browsing review, real email-provider setup, and live browser authentication/meeting verification remain. This worktree contains local changes only; no push, merge, deployment, account modification, or production data mutation was performed.
