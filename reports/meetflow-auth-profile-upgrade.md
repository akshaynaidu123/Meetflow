# Meetflow Authentication and Profile Upgrade

## Summary

The existing React/Vite authentication pages, Express authentication routes, MongoDB/Mongoose users, and Render-served meeting workspace remain in place. The email/password and OTP flows received focused validation changes; protected profile APIs and a profile settings panel were added to the meeting workspace. The Google Sign-In button and Google OAuth initiation/callback implementation were not changed.

This is a local code and mocked-test result. It is **not a live deployment verification**. The current branch is `vercel-preview` at `b3e33ee`; all working-tree changes remain local and uncommitted. The root `.env` was not read or changed, and Git reports it ignored and untracked.

## Existing architecture

- React authentication pages are in `client/src/main.jsx`; Vite builds to `client/dist`.
- Express authentication and session-cookie handling are in `server/src/auth.js`.
- The authenticated meeting workspace is served by Express from `app/static/index.html` and `app/static/app.js` at `/meetings`.
- Mongoose user, OTP, reset-token, and meeting models are in `server/src/models.js`.
- Email uses the existing delivery adapter. The current local worktree also contains earlier, uncommitted Resend HTTPS adapter work; it was preserved.
- Google OAuth continues to use the existing Google auth library, the `/api/auth/google` initiation route, the `/api/auth/google/callback` route, the existing state cookies, and the current normal Meetflow session.

## Findings and repairs

### Email/password sign-in and registration

- Password sign-in already verifies the existing scrypt hash and does not create accounts. Google-only accounts have no `passwordHash` and continue to receive the ordinary invalid-credentials response without being assigned a password.
- Password sign-in now refuses a password account without `verifiedAt`, and it does not issue a session cookie in that case.
- Registration now sends the accepted-terms flag to the backend. The backend requires acceptance before issuing a registration code and records an optional `termsAcceptedAt` value in the OTP challenge and resulting user record.
- Registration still checks the normalized email before sending an OTP. “An account already uses this contact” was caused by finding an existing user record at that normalized email; there is no evidence here that the lookup is inconsistent. The response now says to sign in with Google or the existing email method. The production database was not queried, so the cause for any particular email cannot be confirmed from this local run.
- Duplicate Google/email accounts are not silently merged or overwritten.

### OTP and password recovery

- The existing OTP implementation retains hashed verification material, five-minute expiry, attempt limits, resend cooldowns, and IP/contact rate limits. Tests cover registration, expiry, incorrect/limited attempts, resend handling, and provider failures.
- Password-reset requests now use the same response for unknown addresses and delivery failures, reducing email enumeration. A reset token remains single-use and time-limited; provider failure removes the token and does not claim that a message was accepted.
- The generic verification-delivery error is returned when the selected provider is not configured or rejects the send. Render Free restrictions can prevent SMTP delivery; the source also contains the existing optional Resend HTTPS adapter. No live email send or inbox receipt was performed in this run, so live OTP and reset delivery remain unverified.

### Profile settings and photo storage

The meeting workspace now shows a profile control after `/api/profile` confirms an authenticated session. Its responsive settings modal includes:

- Display name editing, read-only email, verification status, creation date, and authentication methods.
- Default avatar, local image preview, upload status, replace, and remove controls.
- Password change with current-password verification, confirmation, strength/length validation, visibility toggle, and a verified reset link for passwordless accounts.
- Sign-out and a description of the current browser session.

The shared modal now moves keyboard focus into the dialog, traps Tab navigation while open, closes with Escape, and restores focus to the opener.

New authenticated endpoints are mounted under `/api/profile`:

| Method and path | Behavior |
|---|---|
| `GET /api/profile` | Returns a safe profile DTO; excludes password hashes, Google IDs, and tokens. |
| `PATCH /api/profile` | Allows only the authenticated user’s display name to change. |
| `POST /api/profile/avatar` | Accepts JPEG, PNG, or WebP up to 5 MB, checks file signatures, and stores via managed object storage. |
| `DELETE /api/profile/avatar` | Removes only the authenticated user’s managed avatar. |
| `POST /api/profile/password/change` | Verifies the current password, validates the new password, and updates the hash. |

Photo storage uses a signed Cloudinary HTTPS adapter. It stores only the provider reference in MongoDB and does not persist files on Render’s local disk or store base64 in user documents. Uploads return `503` until all required Cloudinary settings are supplied. Mock tests cover upload, replace, deletion, invalid content, configuration errors, and ownership checks; no live Cloudinary account was used.

The Mongoose additions (`termsAcceptedAt` and optional `avatar`) are backward-compatible optional fields. Existing Google records remain valid without a migration. Password change/reset does not revoke other already-issued stateless JWT cookies; logout clears the current browser cookie. This limitation is documented in the README.

## Google Sign-In protection

The `GoogleButton` and `googleAuthUrl(...)` code in `client/src/main.jsx` were not changed. The `/google` and `/google/callback` implementation in `server/src/auth.js` was not changed. Existing regression tests still pass for Google URL selection, allowed and rejected return origins, first-time Google account creation, existing Google account login, callback/session behavior, and session token validation.

These are mocked/unit-level regressions only. Google login was not run through a live browser in this task; hosted Google authentication remains **UNVERIFIED**.

## Files changed

Changes for this upgrade:

- `client/src/main.jsx` — sends the accepted-terms flag with registration; Google button code is unchanged.
- `server/src/auth.js` — terms acceptance, verified-password sign-in guard, clearer duplicate-account response, and non-enumerating reset response.
- `server/src/models.js` — optional terms timestamp and avatar reference fields.
- `server/src/app.js` — mounts the protected profile router.
- `server/src/config.js`, `.env.example`, `render.yaml` — optional Cloudinary configuration; the files also contain earlier local email-provider work described below.
- `server/src/profile.js` — authenticated profile, avatar, and password-change endpoints.
- `server/src/avatar-storage.js` — signed Cloudinary adapter.
- `app/static/index.html`, `app/static/app.js`, `app/static/workspace.css` — profile control and settings UI.
- `server/test/auth.test.js`, `server/test/app.test.js`, `server/test/profile.test.js`, `server/test/avatar-storage.test.js` — regression and unit coverage.
- `README.md` — profile, session, and storage configuration documentation.

The worktree already contained uncommitted email-provider changes before this upgrade. Those files were preserved and were not treated as Google auth changes: `package.json`, `server/src/delivery.js`, `server/src/email-api.js`, `server/scripts/verify-email.js`, `server/test/email-api.test.js`, and `server/test/email-delivery.test.js`. The package lock was not changed by this upgrade, and no new dependency was added.

## Verification results

| Command | Result |
|---|---|
| `npm test` | **PASS — 57/57 tests**, 0 skipped, 0 failed. |
| `npm run build` | **PASS** — Vite 6.4.5 built the React app to `client/dist`. |
| `npm ls --depth=0` | **PASS** — installed top-level dependencies resolved. |
| `npm audit` | **PASS** — 0 vulnerabilities reported. |
| `node --check app/static/app.js` and checks for changed server modules | **PASS** — syntax valid. |
| `git diff --check` | **PASS** — no whitespace errors; Git printed only line-ending normalization notices. |
| `git check-ignore .env` and tracked-file check | **PASS** — `.env` is ignored and is not tracked. |

Tests did not connect to Atlas, send email, authenticate through Google in a browser, or contact Cloudinary. No production records were read or modified.

## Environment configuration

Set values only in the relevant hosting dashboard; this report lists names only.

### Render backend

Existing backend settings: `NODE_ENV`, `PORT`, `CLIENT_ORIGIN`, `CLIENT_ORIGINS`, `MONGODB_URI`, `JWT_SECRET`, `OTP_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, and `VITE_WS_URL`.

Email delivery uses either the existing SMTP names `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM`, or the HTTPS provider settings `EMAIL_PROVIDER`, `RESEND_API_KEY`, and `RESEND_FROM`. `EMAIL_TEST_TO` is optional and should only target an explicitly controlled test inbox.

Profile photo storage is optional; configure all three names together on Render to enable uploads: `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET`. Keep the API secret on the backend only. If these are not configured, users retain the default avatar and upload requests clearly report that storage is unavailable.

### Vercel frontend

No new Vercel value is needed for this feature. Keep the existing `VITE_API_BASE_URL` set to the backend HTTPS origin. Do not put Cloudinary, SMTP, Resend, JWT, OTP, MongoDB, or Google client secret values in Vercel `VITE_*` variables.

### External setup

- For Resend, select the provider and configure its backend values after verifying a sender domain. A mocked test does not establish live delivery.
- For Cloudinary, configure the three backend values in Render and verify a test upload/delete with a controlled account after review.
- No Google Cloud Console change is required for these changes. The existing production callback remains `https://meetflow-ueqh.onrender.com/api/auth/google/callback`.

## Feature verification matrix

| Feature | Status | Evidence / limitation |
|---|---|---|
| Google button and OAuth flow preserved | **PASS (regression tests)** | Source flow was left unchanged; mocked Google creation/login/state tests pass. Live browser login is unverified. |
| Email/password login | **PASS (unit tests)** | Correct/incorrect password, scrypt hash, verified account, Google-only account, and unverified account cases are covered. No live user account was used. |
| New registration and duplicate handling | **PASS (unit tests)** | Required fields, accepted terms, duplicate behavior, OTP verification, and account creation are covered. |
| OTP verification and resend limits | **PASS (unit tests)** | Hashed code, expiration, attempts, and provider errors covered. Live provider delivery is **UNVERIFIED**. |
| Forgot/reset password | **PASS (unit tests)** | Generic reset response, single-use token, expiry/weak-password paths and post-reset login are tested. Live email is **UNVERIFIED**. |
| Profile read/update and authorization | **PASS (unit tests)** | Safe DTO, authenticated identity, rejected user-ID/auth-field edits, and actual app route protection are covered. |
| Password change | **PASS (unit tests)** | Current password required; new hash verified; linked Google ID preserved. Cross-device session revocation is not implemented. |
| Profile photo storage | **BLOCKED for live use** | Mocked signature, content type, 5 MB policy, ownership, replace, and delete tests pass. Requires Cloudinary settings and a live provider check. |
| Existing MongoDB records | **UNVERIFIED live** | Schema fields are optional and backward-compatible; no Atlas connection or record mutation was performed. |
| UI browser journey | **UNVERIFIED** | Static JavaScript syntax and server asset route are tested; no browser automation is installed/run. |
| Production deployment | **NOT DEPLOYED** | No push, merge, Render/Vercel deployment, or dashboard change was made. |

## Manual end-to-end checklist

1. Configure the production email provider on Render and use a controlled test inbox.
2. Deploy only after reviewing this local diff; then register one new test address, receive the code, verify it, sign in, refresh, and sign out.
3. Try incorrect credentials, request a reset, complete it once, and confirm that replaying the reset link is rejected.
4. Sign in with an existing Google account and confirm the Google button and callback still return to the usual Meetflow session.
5. Open `/meetings`, use **Profile**, save a display-name edit, and verify it remains after reopening the page.
6. If Cloudinary is configured, upload a supported image, replace it, remove it, and confirm an oversized or mismatched file is rejected.
7. Verify profile requests fail with `401` after logout and that the workspace returns to the sign-in flow.

## Readiness

**CONDITIONALLY READY for local review and deployment testing.** The automated suite and build pass, and no Google OAuth implementation changes were made. A production/company demonstration that depends on email verification or profile photo upload is not fully verified until the backend email provider and optional Cloudinary service are configured and tested. A real browser sign-in and deployed profile flow remain unverified. Previously exposed credentials still require rotation before production use; no credential rotation was performed here.
