# Meetflow Render Backend Security Remediation

## Scope and result

Targeted review of Express authentication, OAuth callback handling, backend page routing, static workspace access, and the replacement Render configuration. No deployment, external account changes, credential rotation, or production database operations were performed.

The source is suitable for a controlled deployment after the manual configuration and credential-rotation steps below. This does not verify the new host, Google Safe Browsing status, live OAuth, cookies, database access, email delivery, or real-time meetings.

## Confirmed issues and fixes

- Express previously served the Vite login application from the backend build and used a catch-all SPA response. The backend now redirects `/` to the configured `CLIENT_ORIGIN`, no longer serves `client/dist`, and returns JSON 404 responses for unknown paths. Vercel remains the intended login and registration frontend.
- The meeting workspace shell was directly available at `/static/index.html`, bypassing the `/meetings` page gate. Direct and URL-encoded requests to that file now return 404; `/meetings` still serves it after session validation. Its JS/CSS assets remain available.
- Unauthenticated `/meetings` requests previously redirected to the backend host. They now redirect to the configured frontend and preserve only a validated meeting code. The root redirect drops the incoming query string.
- Production Google OAuth previously used the default query response, placing the authorization code and state in the callback URL. Production now requests Google's `form_post` response mode, parses URL-encoded data only on the callback route, and rejects production GET callbacks. Local development retains its GET callback behavior. Existing state-cookie validation, account handling, and session issuance remain in place.
- The Google form callback is exempted from CORS rejection only for `POST /api/auth/google/callback`, URL-encoded form data, and the exact `https://accounts.google.com` origin; no cross-origin access headers are granted. Untrusted origins remain rejected.
- Password reset links now carry the reset token in a URL fragment instead of a query parameter. The frontend immediately removes it with `history.replaceState` before using it. Legacy query links are still accepted during transition and cleaned in the browser. Reset tokens remain single-use, time-limited, and hashed in storage.
- The Render build no longer builds the Vite frontend, because the Express service does not serve that frontend after this change.

No evidence in the reviewed routes indicated an alternate credential collection or an open external return redirect. Google return origins remain exact allow-list matches. Unmapped legacy API paths return JSON 404s; the Python legacy application is not the Render start target.

## Replacement Render settings

| Setting | Value |
|---|---|
| Root directory | Repository root (`.`) |
| Runtime | Node.js; `package.json` requires Node.js 20 or newer |
| Build command | `npm ci` |
| Start command | `npm start` (`node server/src/index.js`) |
| Health check path | `/api/health` |
| Listener | Render-provided `PORT`, bound to `0.0.0.0` |
| Service name | `meetflow-backend-replacement` (distinct from the suspended service) |

The new hostname is assigned by Render and is not known yet. Do not configure an old backend hostname. After creation, use the assigned HTTPS origin consistently in the settings below.

### Render environment variable names

Required for the application: `NODE_ENV`, `MONGODB_URI`, `CLIENT_ORIGIN`, `JWT_SECRET`, `OTP_SECRET`.

Google OAuth: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`.

Choose one email provider:

- HTTPS provider: `EMAIL_PROVIDER`, `RESEND_API_KEY`, `RESEND_FROM`; set the provider to `resend` and use a verified sender domain.
- SMTP provider: `EMAIL_PROVIDER`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`. Render Free may block SMTP egress; use the HTTPS provider there.

Optional: `CLIENT_ORIGINS` (exact additional frontend origins only), `VITE_WS_URL` (WSS origin override), `EMAIL_TEST_TO`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`. `PORT` is assigned by Render.

### Vercel environment variable names

- `VITE_API_BASE_URL` — the new Render HTTPS origin, without a path.
- `VITE_WS_URL` — optional WSS override if the Vercel-served frontend is configured to connect directly to signaling; the current meeting page is served by the backend and uses its runtime configuration.

Do not put server secrets in Vercel variables or any `VITE_*` variable.

## OAuth, CORS, cookies, and services

- After the new service has a hostname, set Render `GOOGLE_REDIRECT_URI` to `https://<new-render-service>.onrender.com/api/auth/google/callback` and add that exact URI to the Google OAuth Web Client's authorized redirect URIs. This cannot be completed before the hostname exists.
- Set Render `CLIENT_ORIGIN` to the Vercel frontend's exact HTTPS origin. Add only explicitly needed Preview origins to `CLIENT_ORIGINS`; wildcards are rejected.
- The backend session cookie remains `HttpOnly; Secure; SameSite=None` in production. Frontend API calls must include credentials. Cross-site cookies between Vercel and Render can still be blocked by browser privacy settings; test in the target browser. If blocked, use frontend and API custom domains under the same registrable domain and configure TLS/DNS before changing cookie policy.
- Permit the new Render service's outbound access in Atlas Network Access and use a rotated database credential. Verify health readiness and CRUD only against an isolated test database before directing real users to it.
- Configure HTTPS email delivery and verify the sender domain. A mocked test or provider configuration is not evidence that a real message was delivered.
- WebSocket upgrade handling remains on the persistent Node service and requires WSS in production. Keep a single Render instance unless room state is made shared or routing is otherwise coordinated. WebSocket/WebRTC behavior was not tested against a new hosted service.

## Validation

| Command | Result |
|---|---|
| `npm test` | PASS — 65 tests, 0 failures |
| `npm run build` | PASS — Vite production build completed |
| `npm audit` | PASS — 0 vulnerabilities reported |
| `git diff --check` | PASS — exit code 0; Git emitted only a line-ending normalization warning for a test file |

Regression tests cover production `form_post` callback selection, callback parsing and session creation, rejection of non-allow-listed Google return origins, exact CORS handling for Google's form callback, reset token URL cleanup, backend root and meeting redirects, direct static page denial, and unknown API handling.

No live OAuth/browser flow, Render endpoint, Atlas connectivity, email delivery, or WebSocket/WebRTC session was tested.

## Required actions before controlled deployment

1. Rotate every credential previously exposed: MongoDB database password/URI, Google OAuth client secret, SMTP app password, `JWT_SECRET`, `OTP_SECRET`, and any exposed Resend or Cloudinary credentials. Changing JWT/OTP secrets invalidates existing sessions and outstanding OTP material. Do not reuse old values.
2. Create a distinct replacement Render service and set only the environment variable names listed above with newly issued values.
3. Add the new Google callback URI and update the Vercel `VITE_API_BASE_URL` to the assigned HTTPS origin.
4. Confirm Atlas access, `/api/health`, Google OAuth in a real browser, cross-site cookie persistence, email receipt/OTP verification, and WebSocket/WebRTC with two authorized test clients.
5. Check the new hostname with Google Safe Browsing and request a review if it is flagged. Local tests cannot establish Google's decision or guarantee approval.

**Verdict:** Conditionally ready for controlled deployment after rotations and replacement-service configuration. Not verified or ready for a public production claim until the live checks above pass.
