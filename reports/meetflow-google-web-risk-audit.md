# Meetflow Google Web Risk Security Audit

**Audit date:** 2026-11-25  
**Branch / starting commit:** `vercel-preview` / `c1b851d`  
**Scope:** Local repository and generated local build only. No deployment, hosting dashboard, Google account, production database, or flagged Render endpoint was changed or accessed.

## Executive summary

The source review found and fixed a post-authentication open redirect in the React login flow. It also removed landing-page claims that did not match the current authentication requirement and configured room limit. No deceptive Google login form, third-party JavaScript injection, unexpected credential destination, arbitrary upload host, or malicious dependency was found in the inspected production path.

This is **not a Google Web Risk clearance**. The precise Google finding and sample URLs were not available, and the deployed Render service is reportedly suspended, so its served pages and current deployment artifact could not be compared with this checkout. Before a new deployment, rotate the previously exposed credentials and address the historical SQLite database still present in Git history. The legacy FastAPI app is not selected by the current Render manifest, but it must not be deployed as-is because its meeting APIs are unauthenticated.

## Architecture reviewed

- The active frontend is React/Vite (`client/src/main.jsx`, `client/index.html`); Vercel builds to `client/dist`.
- The active backend is Express (`server/src/index.js`, `server/src/app.js`); `render.yaml` starts it with `npm start`, and it serves the protected meeting workspace from `app/static/`.
- Google sign-in uses `google-auth-library` in `server/src/auth.js`. The frontend sends users to the configured backend OAuth route; it does not collect Google passwords.
- MongoDB/Mongoose is the active database path. The Node health endpoint reports database readiness without exposing connection settings.
- `app/main.py` and `legacy_api/index.py` are an older FastAPI/SQLite implementation. The current Render manifest does not start it, and `vercel.json` does not route requests to it.

## Confirmed findings and fixes

### 1. Post-auth redirect accepted a browser-normalized external URL — fixed

The previous `dashboardDestination()` accepted a `next` query parameter beginning with `/` unless it began with `//`. Browsers also normalize backslashes in special-scheme URLs; `"/" + backslash + "attacker.example/path"` resolves to `https://attacker.example/path`. That meant a login or session redirect could send a user off-site after authentication. This is a confirmed open redirect and could be abused in phishing links, but there is no evidence it caused Google’s specific classification.

`shared/runtime-config.js` now provides `safeMeetingDestination()`, which parses the target against the current origin, requires the exact `/meetings` path and same origin, and accepts only a single valid meeting-code parameter. `client/src/main.jsx` uses this helper when creating the post-login and welcome destinations. Invalid targets fall back to `/meetings`. Google OAuth initiation, callback, state validation, and origin allow-listing were not changed.

Regression coverage explicitly proves the browser URL parser turns the single-backslash attack into an external origin and that the helper rejects it. It also rejects protocol-relative, encoded-backslash, absolute URL, unexpected route, extra query, and invalid meeting-code targets.

Evidence: [shared/runtime-config.js](../shared/runtime-config.js#L56), [client/src/main.jsx](../client/src/main.jsx#L24), [production-integration.test.js](../server/test/production-integration.test.js#L68).

### 2. Landing-page claims conflicted with actual access and capacity — corrected

The static meeting page said “No account needed” / “No account required,” although the Express `/meetings` page and meeting APIs require a valid session. It also advertised “100+ people,” while the Node signaling admission limit is 100 and peer-to-peer media capacity is not load-tested. The page now says sign-in is required and no longer promises a participant capacity. Regression coverage checks that those claims do not return.

Evidence: [app/static/index.html](../app/static/index.html#L30), [app/static/index.html](../app/static/index.html#L107), [app.test.js](../server/test/app.test.js#L109).

### 3. Meeting database was committed to history — confirmed exposure, not rewritten

`data/connectspace.db` is absent from the current tracked tree and is ignored by `.gitignore`, but the Git history contains the binary blob. Metadata-only inspection found two tables with 118 meeting rows and 29 note rows; record contents were not read or printed. The file was later deleted from the branch, which does not remove its earlier Git objects. Earlier project context confirms the repository was public while this history existed, so treat all contents of that historical database as exposed until the owner completes a sensitivity review.

No history rewrite was performed. Restrict repository access and assess whether the historical blob needs coordinated history cleanup. Any cleanup would require a backup, coordination with collaborators, and explicit approval before rewriting or force-pushing.

Evidence: historical path `data/connectspace.db`, added in commit `35915ff` and deleted in `566dc07`; current `.gitignore` excludes `/data/*.db`.

### 4. Legacy FastAPI app is unsafe if separately exposed — inactive in declared deployment

`app/main.py` exposes unauthenticated list/create/read/cancel/notes operations and a WebSocket endpoint. This is a confirmed risk if that app is run or deployed. The current Render service configuration uses the Node `npm start` command and Vercel serves the React frontend; neither current deployment manifest selects the Python app. Do not use `legacy_api/index.py` as a production entry point. It was left unchanged to avoid altering an inactive legacy implementation.

Evidence: [app/main.py](../app/main.py#L131); active start configuration is in [render.yaml](../render.yaml#L6).

## Review of requested security areas

- **Login appearance and credential destinations:** the sign-in and registration pages are Meetflow-branded. Password fields submit to the configured Meetflow backend. The Google button redirects to the configured backend OAuth initiation route, which redirects to Google; there is no Google password form or collection of Google credentials on Meetflow.
- **OAuth and redirects:** OAuth state is random and checked at callback; return origins are selected from exact configured frontend origins; Google ID tokens are verified for the configured audience and verified email. The post-auth `next` issue described above was the confirmed open redirect.
- **Recovery and OTP:** password reset uses a random single-use token, stores its hash, expires it after 30 minutes, and returns a generic reset-request response. OTP values are HMAC-hashed at rest, expire after five minutes, and have attempt/send limits. No OTP or password was found in logging code. Automated provider tests confirm sanitized failure messages.
- **Cookies / cross-origin behavior:** production session cookies are `HttpOnly`, `Secure`, and `SameSite=None`; CORS uses explicitly configured origins with credentials, and WebSocket upgrades also validate the origin and session. Browser third-party-cookie restrictions between `vercel.app` and `onrender.com` may still affect sign-in persistence; that is an integration limitation, not evidence of deceptive content. Do not weaken cookie or browser protections to work around it.
- **Scripts and external resources:** the inspected HTML loads local application scripts. No third-party JavaScript, iframe, `eval`, or `new Function` usage was found. External resources are Google Fonts CSS/font files and user-clicked Pexels attribution links; the Pexels media assets are stored locally. No `feedback.js` file/reference was found in the repository.
- **HTML injection:** dynamic meeting/profile content inserted into HTML templates is escaped; chat and status messages use text APIs. No React `dangerouslySetInnerHTML` was found.
- **Uploads and downloads:** profile images are accepted only on authenticated profile routes, constrained to JPEG/PNG/WebP and 5 MB, checked by file signature, and sent to a fixed Cloudinary HTTPS API when configured. No arbitrary file hosting/download route was found. Meeting recordings are created and downloaded locally in the browser; they are not uploaded to the server.
- **Dependencies:** `npm audit` reported zero known vulnerabilities. This is not a malware-provenance guarantee, but the lockfile does not rely on custom Git dependencies in the inspected package manifest.
- **Environment and secret handling:** root `.env` exists locally, is ignored by Git, and was not read or printed. `.env.example` is the only `.env*` file tracked. A scan of current non-ignored files and 4,792 Git objects found no production-format private key, access token, or credential-bearing MongoDB URI. The only credential-shaped matches were placeholders and synthetic redaction-test fixtures.
- **Build artifact:** the Vercel-mode local build, given the documented public Render API origin as a process-only build variable, contained that backend origin, contained no localhost/loopback URL, and referenced no external scripts. This verifies the local artifact only; it does not establish which commit or environment variables the currently deployed Vercel project serves.

## Possible but unconfirmed Web Risk causes

- The exact Google Security Issues category and sample URLs were not provided. A local source audit cannot establish the reason Google or Render flagged the live service.
- The Render service was reported suspended. No request was made to bypass browser warnings or inspect the suspended service. Any injected content, redirect behavior, or artifact mismatch that exists only in the deployed instance remains unverified.
- The active Vercel and Render deployment commits/settings were not available through hosting dashboards. Earlier project context reported Render serving commit `51534b9`, but that was not rechecked. A locally generated build cannot prove which commit or environment variables the deployed projects serve.
- The historical SQLite database may contain sensitive meeting content; only schema and counts were checked. Its content sensitivity was not assessed.
- Previously exposed credentials may have been reused or copied outside this repository. Repository scans cannot prove external secrets remain private.
- A cross-site cookie block may cause an authentication loop in some browser privacy modes, but no such behavior was reproduced here and it is not evidence of a phishing page.

## Files changed

- `shared/runtime-config.js` — added strict post-auth meeting destination validation.
- `client/src/main.jsx` — routes post-auth redirects through the validator while preserving valid meeting codes.
- `server/test/production-integration.test.js` — added open-redirect regression cases, including browser backslash normalization.
- `app/static/index.html` — corrected unsupported account-free and 100+ participant claims.
- `server/test/app.test.js` — added copy regression assertions.
- `reports/meetflow-google-web-risk-audit.md` — this report.

## Verification results

| Check | Result |
|---|---|
| `npm test` | PASS — 61 tests passed, 0 failed, 0 skipped |
| `npm run build` | PASS — Vite production build completed to `client/dist` |
| Vercel-mode `npm run build` with `VERCEL=1` and public `VITE_API_BASE_URL` | PASS — expected Render API origin in bundle; no localhost/loopback URL |
| `npm ls --depth=0` | PASS — declared top-level dependencies resolved |
| `npm audit` | PASS — 0 known vulnerabilities reported |
| `git diff --check` | PASS — no whitespace errors; Git emitted only a line-ending normalization warning for a test file |
| Git secret-pattern scan | PASS with caveat — no production-format secret found; see synthetic fixtures and historical database finding above |
| Live Google OAuth, email delivery, Render service, browser warning, and Google review | UNVERIFIED — requires live services/Google’s reports and a browser after safe restoration |

No code was pushed or deployed. No production database records were changed. No hosting settings or Google settings were modified.

## Mandatory credential remediation

Credentials disclosed earlier in the project conversation must be treated as compromised even though no production credential was found in the repository scan. Before redeployment, rotate and update the applicable secrets without putting their values in Git or reports:

- MongoDB Atlas database-user password / connection URI.
- `JWT_SECRET` and `OTP_SECRET` as separate random values. Rotating the JWT secret invalidates existing sessions; rotating the OTP secret invalidates outstanding codes.
- Google OAuth client secret (`GOOGLE_CLIENT_SECRET`).
- SMTP app password (`SMTP_PASSWORD`) and any Resend API key if used.
- Cloudinary API secret if managed image storage is configured.

After rotation, confirm the active values only in the relevant secret manager and test integrations against non-production/test accounts. Do not reuse the previously exposed values.

## Google security review procedure

1. Verify ownership of the affected hostname in Google Search Console and inspect **Security issues** for the exact category and sample URLs. Google says the Security Issues report is the authoritative place to review detected examples and status; reports may not list every affected URL. See [Google Search Console Security issues report](https://support.google.com/webmasters/answer/9044101?hl=en).
2. Compare each sample URL with the active source and the exact deployed build. Check redirects, response headers, static assets, logs, and hosting deployment history. If Search Console indicates hacked content, clean all affected pages and address the entry point before requesting review.
3. Deploy only after credential rotation and an artifact review. Then use Search Console’s **Request review** action, explain the confirmed open redirect correction and content corrections, document the credential and history remediation, and include the exact test/deployment evidence. Google advises requesting review only after the issues are fixed and notes review may take days to weeks. See [Google’s guidance for sites labeled dangerous](https://support.google.com/webmasters/answer/6347750?hl=en).
4. If the verified property has no actionable issue and you believe the classification is erroneous, use the false-positive/report link in Google’s Security Issues guidance. Do not bypass Chrome warnings. Confirm status again after Google’s review and allow time for warning systems to update.

## Deployment readiness verdict

**NOT READY for a new public deployment yet.** The local code fixes pass tests and build checks, but this does not clear Google Web Risk. Rotate the exposed credentials, assess and remediate the historical database exposure, ensure the inactive unauthenticated FastAPI app is not deployed, and obtain the actual Security Issues report/sample URLs. Recheck the exact Vercel and Render artifacts after approved deployment, then request Google review. No such external review or deployment was performed during this audit.
