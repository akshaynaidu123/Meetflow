# Meetflow Company Submission Readiness

**Audit date:** 2026-11-20  
**Branch:** `vercel-preview`  
**Local HEAD:** `51534b9`  
**Scope:** Local source and automated checks, plus read-only checks against the supplied Render and Vercel Preview URLs. No deployment, account settings, Git history, or production records were changed.

## A. Executive summary

The existing React/Vite + Express/MongoDB application builds successfully and its Node test suite passes **32/32 tests**. Focused fixes address the blank saved-meetings list, module loading in the Express-served meeting page, early WebRTC ICE candidate loss, incorrect API response parsing, build environment precedence, malformed JSON status handling, and shutdown cleanup.

The supplied Render backend is reachable: `/api/health` returned HTTP 200 with `status: ok` and `database: mongodb`; the supplied Preview origin passed credentialed CORS preflight; OAuth initiation returned 302 to Google and used the expected Render callback URI. The Preview page itself redirects to Vercel's SSO gate, so a real browser session could not be verified.

**Verdict: NOT READY for a live company demonstration yet.** Mandatory credential rotation, the reported Chrome Dangerous Site warning, the Render Free SMTP restriction, and unverified real browser OAuth/session and two-person meeting flows remain. Local changes are uncommitted and are not on Render or Vercel.

## B. Root causes and repairs

| Confirmed issue | Repair |
|---|---|
| `app/static/app.js` now imports ES modules, but `app/static/index.html` loaded it as a classic script. A browser would reject the import and the meeting UI would not initialize. | Marked the script as `type="module"`; Express asset tests verify the module files are served as JavaScript. |
| `renderMeetings()` returned the “Search your meetings” empty state whenever the query was blank, hiding every saved meeting. | Extracted `filterMeetings()` and render saved meetings with an empty query; added regression coverage. |
| WebRTC ICE candidates were discarded if they arrived before the peer connection or remote description. | Added a bounded per-peer ICE queue, flush after remote descriptions, and cleanup when peers leave. |
| The meeting API parser treated invalid JSON/HTML as an empty object, masking Vercel SPA fallback or backend errors. | Shared response parsing now rejects HTML and invalid JSON with an actionable error; requests use `cache: "no-store"`. |
| Vite build validation preferred `.env` over process-level `VITE_API_BASE_URL`, making an explicit hosted/CI value lose to a local setting. | Process environment now takes precedence; a Vercel-mode build was verified with the Render origin and no localhost API target in the generated bundle. |
| API responses, including session checks, were cacheable by default; malformed/oversized JSON could be reported as an internal error. | Added `/api` `no-store` headers and safe 400/413 request-body errors. Meeting routes already require authentication; a regression test confirms unauthenticated access returns 401. |
| The health text described a 100-person signaling limit as tested media capacity. | Both active Express and legacy FastAPI health text now distinguish admission limit from real-world peer-to-peer media capacity. |
| Shutdown closed listeners without an explicit bounded WebSocket client drain. | Added graceful WebSocket/HTTP shutdown with a 10-second bound and Mongoose disconnect; covered by a live local WebSocket test. |
| README guidance incorrectly described the production Google callback as a frontend-origin URL. | Corrected it to use the Express/Render backend callback. |

Relevant implementation references: [vite.config.js](../vite.config.js:8), [app/static/index.html](../app/static/index.html:150), [app/static/app.js](../app/static/app.js:127), [app/static/meeting-list.js](../app/static/meeting-list.js:1), [app/static/ice-candidate-queue.js](../app/static/ice-candidate-queue.js:1), [app/static/api-response.js](../app/static/api-response.js:1), [server/src/app.js](../server/src/app.js:34), [server/src/index.js](../server/src/index.js:79), [server/src/lifecycle.js](../server/src/lifecycle.js:1), [server/src/auth.js](../server/src/auth.js:245), [server/src/config.js](../server/src/config.js:100), and [app/main.py](../app/main.py:127).

The authentication navigation trace did not show an unconditional redirect loop: the Vercel `/meetings` page redirects once to the configured backend, auth pages perform one `/api/auth/me` check, and the welcome page returns a 401 session to login. The repeated document loads from the original browser recording were not reproducible here; Vercel SSO blocked access to the deployed page, so that browser symptom remains unverified.

## C. Changes made

- `vite.config.js`: prefer process environment values for Vite API URL validation.
- `app/static/index.html`, `app/static/app.js`: enable ES modules; fix meeting filtering, JSON handling, ICE ordering/cleanup, and awaited meeting launch errors.
- `app/static/api-response.js`, `app/static/meeting-list.js`, `app/static/ice-candidate-queue.js`: add small shared/testable helpers.
- `shared/api-response.js`: re-export the shared API response parser for the React client and tests.
- `server/src/app.js`: disable API caching, correct capacity wording, and return safe 400/413 responses for invalid/oversized JSON.
- `server/src/index.js`, `server/src/lifecycle.js`: perform bounded graceful shutdown.
- `app/main.py`: correct the legacy health endpoint capacity wording; this FastAPI app remains separate from the primary MERN application.
- `server/test/app.test.js`, `server/test/production-integration.test.js`, `server/test/signaling.test.js`: add regression tests.
- `README.md`: use `npm ci`, document Render Free SMTP limits and deployment variables, and correct production OAuth callback guidance.

No package or lockfile changes were needed. Existing untracked `.vscode/` content was left untouched. Generated build output remains ignored.

## D. Test results

| Command/check | Result |
|---|---|
| `npm test` | **PASS — 32 passed, 0 failed, 0 skipped.** Includes auth/OTP unit tests, Vercel routing/config tests, meeting filtering, CORS, signaling, ICE queue bounds, and shutdown. OTP provider failure log is an expected mocked test case. |
| Vercel-mode `npm run build` with `VERCEL=1` and `VITE_API_BASE_URL=https://meetflow-ueqh.onrender.com` | **PASS.** Vite 6.4.5 transformed 2,074 modules and generated `client/dist`. Bundle check found the Render origin and no `localhost:8000`/`127.0.0.1:8000` API target. |
| `npm ls --depth=0` | **PASS.** Declared top-level dependencies are present. |
| `npm audit` | **PASS — 0 known vulnerabilities reported.** |
| `git diff --check` | **PASS.** Git emitted only LF-to-CRLF working-copy notices; no whitespace errors. |
| Tracked-source secret-pattern scan | **PASS for scanned patterns — 0 matching tracked files.** `.env` is ignored by `.gitignore` and is not tracked. This scan is not a complete historical Git audit. |
| `python -m pytest -q` | **BLOCKED during collection:** system Python lacks `sqlalchemy` (`ModuleNotFoundError`). The attempt used a disposable temp SQLite URI, not the repository database. No Python dependencies were installed. `app/main.py` is the legacy app, not the primary runtime. |

No production database writes or local server startup were performed. Starting the local backend would initialize Mongoose indexes against the configured database; that was avoided to protect existing data. The legacy Python app was not launched.

## E. Feature verification matrix

| Area | Status | Evidence / limit |
|---|---|---|
| Frontend production build and API target | **PASS** | Vercel-mode build succeeded; generated frontend bundle targets the supplied Render origin and contains no localhost API origin. Deployed Preview bundle could not be inspected through Vercel SSO. |
| SPA routing / refresh | **PASS** | `vercel.json` keeps the SPA fallback; routing configuration regression test passes. Browser refresh on the protected hosted Preview was not independently tested. |
| Render backend and health | **PASS** | Read-only `/api/health` request returned HTTP 200, `status: ok`, `database: mongodb`. Render config uses `npm start`; source binds `process.env.PORT` to `0.0.0.0`. |
| MongoDB | **PASS** for current readiness; **UNVERIFIED** for CRUD | Live health reports MongoDB readiness. No live create/update/delete test was run to avoid production data changes. Mongoose models/index initialization are part of backend startup. |
| CORS | **PASS** for supplied Preview origin | Live OPTIONS preflight returned 204, exact Preview `Access-Control-Allow-Origin`, and credentials enabled. Origin handling is an explicit allowlist; wildcard credentialed CORS is not used. |
| Google OAuth initiation | **PASS** | Live `/api/auth/google` returned 302 to `accounts.google.com`; the authorization request used `https://meetflow-ueqh.onrender.com/api/auth/google/callback`. |
| Google callback, new/existing account, session persistence/logout | **UNVERIFIED** live | Automated tests cover first-time and existing Google users, validated return origin, and normal session issuance. A live Google callback and browser session were not completed. |
| Password login and invalid credentials | **PASS** in automated tests; **UNVERIFIED** live | Existing auth tests exercise login and rejection behavior using test fixtures. No production login was attempted. |
| Email OTP | **BLOCKED** on Render Free for Gmail SMTP | OTP lifecycle, limits, and mocked provider errors pass unit tests. Render currently blocks outbound SMTP TCP ports 25/465/587, so deployed Gmail SMTP delivery cannot be claimed. Use a paid Render service or integrate a chosen HTTPS mail API without bypassing OTP. |
| Meeting API authorization | **PASS** for unauthenticated rejection | Local test confirms meeting API returns 401 without a session and `Cache-Control: no-store`. Full meeting creation/list/join against MongoDB was not run. |
| WebSocket signaling | **PASS** in local tests; **UNVERIFIED** live | Tests cover joins, targeted signaling, chat sanitization, participant cap, cleanup, and shutdown. Upgrade code checks exact allowed Origin, valid session, user, and active meeting. No live WSS meeting was opened. |
| WebRTC media, camera/mic, screen sharing | **UNVERIFIED** | No two-browser media test was run. Current ICE config has Google STUN only and no TURN service. Peer-to-peer calls can fail behind restrictive NAT/firewalls; mesh media does not establish 100-person capacity. |
| File/recording storage | **UNVERIFIED** for shared uploads | No persistent backend upload service was found. Meeting recording is browser-side `MediaRecorder` output downloaded locally; it is not durable shared storage. |
| Vercel Preview browser | **BLOCKED** by access gate | Read-only `/meetings` request returned 302 to `vercel.com` SSO. This prevented browser console and authenticated navigation verification. |
| Chrome Safe Browsing warning | **UNVERIFIED — high priority** | The previously reported Dangerous Site warning was not independently cleared. Do not bypass browser protection. Check the Google Safe Browsing Transparency Report and Search Console Security Issues; remediate any listed issue and request review. |
| Production deployment | **UNVERIFIED / not changed** | No push, merge, deployment, or hosting-dashboard change was made. Current live Render health/OAuth results reflect the deployed service, not these uncommitted local fixes. |

## F. Manual configuration required

### Vercel

- Configure `VITE_API_BASE_URL` for **Preview** and **Production** as the Render HTTPS origin, with no path. The known Render origin is `https://meetflow-ueqh.onrender.com`.
- Keep backend secrets out of all `VITE_*` variables.
- Vercel Preview protection currently blocks direct browser verification; use an authorized company-review session or an appropriately protected preview workflow.

### Render

Set/verify these names in the Render service; enter values only in Render's secret environment UI:

`NODE_ENV`, `PORT` (Render-provided), `CLIENT_ORIGIN`, `CLIENT_ORIGINS`, `MONGODB_URI`, `JWT_SECRET`, `OTP_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `VITE_WS_URL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, and optional `SMTP_TEST_TO`.

Use the production Vercel origin for `CLIENT_ORIGIN` and add only exact authorized Preview origins in `CLIENT_ORIGINS`. The live Preview preflight currently succeeds. The default WebSocket URL derives from the API origin; if explicitly set, `VITE_WS_URL` belongs to the Render-served meeting client and must use WSS in production.

### Google Cloud Console

Authorized redirect URI: **`https://meetflow-ueqh.onrender.com/api/auth/google/callback`**. The live initiation request confirmed this exact URI. The server-side OAuth implementation redirects to the allowlisted frontend origin after callback.

### Credentials and Safe Browsing

- **Rotate before any external demonstration:** MongoDB database user password, Google OAuth client secret, Gmail app password, `JWT_SECRET`, and `OTP_SECRET`. These were previously exposed and must be treated as compromised. Do not reuse them. JWT rotation invalidates existing sessions; OTP rotation invalidates pending codes.
- Verify the reported Chrome warning via Google Safe Browsing / Search Console and request a review after addressing any issue. Google documents the Security Issues review flow [here](https://support.google.com/webmasters/answer/6347750?hl=en).
- On Render Free, switch to a paid service for SMTP or select and integrate a transactional HTTPS email API. Render's current [Free service limitations](https://render.com/docs/free) prohibit outbound SMTP ports 25, 465, and 587.

## G. Security findings

1. **High — previously disclosed credentials:** rotate all credential classes listed above before the demonstration. The working-tree scan found no high-confidence secret patterns in tracked source, `.env` is ignored and untracked, and no history rewrite was performed. The scan did not certify all historical commits as secret-free.
2. **High — reported browser Dangerous Site warning:** still unresolved/unverified. Do not ask users to bypass it. Follow Google's site-owner remediation and review process.
3. **Medium — cross-site cookie compatibility:** code uses `HttpOnly`, `Secure`, and `SameSite=None` in production, with credentialed fetch and explicit-origin CORS. CORS is correctly configured for the tested Preview origin, but browser privacy controls may still block third-party cookies between `vercel.app` and `onrender.com`. `SameSite=None` does not override browser third-party-cookie restrictions; a custom frontend/API domain under the same registrable site may be needed. See [MDN on third-party cookies](https://developer.mozilla.org/en-US/docs/Web/Privacy/Guides/Third-party_cookies) and [credentialed CORS](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS).
4. **Medium — email availability:** Render Free's SMTP egress restriction prevents the configured SMTP transport from sending. Do not disable OTP; choose a paid plan or an HTTPS email provider.
5. **Medium — real-time scale/reachability:** STUN exists but TURN does not. The room limit is an admission guard, not an established media capacity. Larger meetings need TURN and likely an SFU.
6. **Low — audit scope:** `npm audit` reports no known vulnerabilities. This does not prove the absence of all vulnerabilities or replace review of historical secrets.

## H. Company submission checklist

- [ ] Rotate compromised MongoDB, Google, SMTP, JWT, and OTP credentials; verify updated secrets in Render only.
- [ ] Confirm `VITE_API_BASE_URL` separately in Vercel Preview and Production; deploy the local integration fixes only after review/approval.
- [ ] Verify Google Cloud has the exact Render callback URI above.
- [ ] Resolve the Chrome Safe Browsing warning through Search Console and wait for/recheck review status; do not bypass it.
- [ ] Replace Render Free SMTP delivery with a paid SMTP-capable plan or configured HTTPS mail provider; test only to an explicitly controlled address.
- [ ] Complete a browser test of registration/OTP, password login/logout, Google new/existing account login, protected route refresh, and session persistence.
- [ ] Complete a two-browser meeting test: join/leave/rejoin, media permissions, offer/answer/ICE, chat, screen share, disconnect cleanup, and test across separate networks. Configure TURN before relying on calls across restrictive networks.
- [ ] Confirm whether company reviewers expect shared file uploads; the current recording flow downloads locally and has no persistent upload storage.
- [ ] Review and stage only intended files. Preserve the unrelated untracked `.vscode/` directory unless the owner decides otherwise.
- [ ] After approval, commit/push only to `vercel-preview`, validate a protected Preview, then merge/deploy Production only after acceptance. No Git or deployment action has been taken in this audit.

For review after approval, the explicit staging/commit commands are:

```powershell
git status --short
git add README.md app/main.py app/static/app.js app/static/index.html app/static/api-response.js app/static/ice-candidate-queue.js app/static/meeting-list.js server/src/app.js server/src/index.js server/src/lifecycle.js server/test/app.test.js server/test/production-integration.test.js server/test/signaling.test.js shared/api-response.js vite.config.js reports/meetflow-company-submission-readiness.md
git diff --cached --check
git diff --cached --stat
git diff --cached
git commit -m "Stabilize Meetflow meetings and production integration"
```

These commands have **not** been run. A push requires separate approval after staged-content and commit review.

## I. Final verdict

**NOT READY for a live company demonstration.** The code/build and automated checks are in good shape, and the Render health, Preview CORS, and OAuth initiation probes passed. The known credential exposure, unresolved Safe Browsing warning, blocked production email path, Vercel SSO gate, and unverified live browser authentication/meeting media prevent a defensible end-to-end success claim. These blockers require the manual actions above; this report does not claim that live login, email, or WebRTC meetings work end to end.
