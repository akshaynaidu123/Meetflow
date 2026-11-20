# SMTP email OTP verification report

Date: 2026-11-13 (Asia/Kolkata)

## Status

SMTP authentication, test-email receipt, live registration OTP verification, account creation, and password login all succeeded.

## Root cause

The root .env contained all five SMTP fields, while delivery checked process.env directly. The previous dotenv/config import resolved .env relative to process.cwd(), and a running process does not reload .env after it changes. The original process environment was not captured, so it is not possible to distinguish a wrong working directory from a stale server process as the immediate trigger. Both can leave delivery seeing empty values despite a populated root .env; the new configuration removes that ambiguity.

The backend now loads the repository-root .env by path. Configuration prefers nonempty process environment values and falls back to the parsed root .env. The delivery service reads from the shared configuration object, trims and detects empty fields, and reports only missing variable names.

## Files changed

- server/src/config.js: explicit root .env loading and normalized SMTP configuration.
- server/src/delivery.js: shared Nodemailer transport, STARTTLS on port 587, certificate verification, connection/greeting/socket timeouts, SMTP verification, and a test-email function restricted to SMTP_TEST_TO.
- server/scripts/verify-smtp.js: safe SMTP verify command; sends only when explicitly passed --send-test-email and SMTP_TEST_TO is configured.
- package.json: added verify:smtp script. Nodemailer was already installed (10.3.1); no package installation was needed.
- .env.example: documented optional SMTP_TEST_TO.
- server/src/auth.js: OTP TTL now matches the five-minute verification lifetime.
- server/test/auth.test.js: tests for OTP expiry and duplicate registration in addition to existing authentication coverage.
- Root .env: configured Gmail SMTP host/port, the supplied app password, and the designated test recipient. Values are omitted. Git confirms .env remains ignored.

## SMTP and email checks

- Running config resolution from both the repository root and server directory found the root .env values.
- Nodemailer verified the Gmail SMTP connection and authentication over STARTTLS on port 587 with certificate checks enabled.
- One test message was submitted to the configured SMTP_TEST_TO recipient, and the user confirmed it arrived.
- SMTP and OTP errors log only error codes/names; no password or OTP is logged.

## OTP and registration checks

The automated suite passed: 11 tests, 0 failures. Coverage includes OTP creation without returning the code, incorrect-code rejection, expiry rejection, resend/cooldown and per-contact limits, attempt limits, email-based registration and login, duplicate-registration rejection, and preservation of email/password authentication.

The new registration address was confirmed absent from Meetflow before sending. The real registration OTP request returned HTTP 200 with a five-minute expiry; no OTP was returned in the API response or logged. The user entered the emailed code in the browser. MongoDB then showed a verified account with a password hash. Password login returned HTTP 200, and GET /api/auth/me confirmed the normal session cookie authenticated the same account. The earlier SMTP_TEST_TO address already had a Meetflow account and was not reused for registration. A temporary generated test password was removed from .env after the login check.

## Application checks

- Backend restarted with the updated configuration and is listening on port 8000.
- GET /api/health returned HTTP 200 with status=ok and database=mongodb.
- Frontend returned HTTP 200 at http://127.0.0.1:5173/.
- GET http://127.0.0.1:5173/api/health returned HTTP 200 through the Vite proxy.
- Backend and frontend remain running.

## Remaining issues

No functional blocker remains. The Gmail app password was shared in chat; rotate it and update the ignored root .env.
