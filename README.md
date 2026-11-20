# Meetflow

Meetflow is a MERN meeting app with password and Google sign-in, email verification, password reset, and a passwordless email-code option for existing accounts. After signing in, people can create meetings, share an invite, and use the existing browser-based video meeting tools.

## Requirements

- Node.js 20 or newer
- A MongoDB database (local or MongoDB Atlas)
- An SMTP account for email codes

## Configure and run on Windows

1. Install Node.js from https://nodejs.org/.
2. Copy `.env.example` to `.env`.
3. Set `MONGODB_URI` to your MongoDB connection string.
4. Generate two different random secrets and put them in `JWT_SECRET` and `OTP_SECRET`:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

5. Add your SMTP host, port, username, password, and verified sender address to the `SMTP_*` variables.
6. To enable Google sign-in, create an OAuth 2.0 Web application client in Google Cloud and set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. For local development, add `http://127.0.0.1:5173/api/auth/google/callback` as an authorized redirect URI. In production, set `GOOGLE_REDIRECT_URI` to the backend origin plus `/api/auth/google/callback` (the Render domain), and register that exact URI in Google Cloud; the callback is served by Express, not the Vercel frontend.
7. Double-click `start.bat`, or run `npm ci` and `npm run dev`.
8. Open the local frontend URL printed by Vite (usually http://127.0.0.1:5173 unless that port is already in use).

The development server serves the React authentication pages on the Vite port and the Express API on the port defined by `PORT` (default 8000). If a port is already occupied, set `PORT` and `VITE_PORT` in `.env` before starting the app. For a production build, run `npm run build`, then `npm start`; Express serves the built React app and meeting UI on the configured port.

For email, port 465 uses TLS and port 587 uses STARTTLS. OTP sending returns a configuration error when SMTP settings are missing; verification codes are never printed to logs or returned by the API. Render Free web services block outbound SMTP ports 25, 465, and 587, so the Gmail SMTP configuration cannot deliver email from a Free Render backend ([Render Free service limitations](https://render.com/docs/free)). Use a paid Render service or integrate a transactional email provider over HTTPS before enabling deployed email flows.

## Authentication and account safety

- New password accounts are only created after a one-time email verification code is confirmed. Passwords are stored as salted scrypt hashes, never as plain text.
- Existing passwordless accounts can continue signing in with a one-time 6-digit email code. They can set a password using the emailed reset flow.
- Google sign-in uses Google's OpenID Connect ID token verification and requires `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
- Password reset links are single-use, expire after 30 minutes, and are delivered through the configured SMTP provider.
- Codes expire after 5 minutes, are stored as keyed hashes, and allow at most 5 verification attempts.
- Requests have resend cooldowns, contact-level send limits, and IP-based rate limits.
- Sessions use a signed, HTTP-only cookie that expires after 7 days, or 24 hours when “Remember me” is unchecked. Cookies use `SameSite=Lax` locally and `SameSite=None; Secure` in production so the Vercel frontend can authenticate to a separate Render origin; production API access is restricted to the exact configured frontend origin.
- Email addresses are unique and must be verified before an account is created.

## Video meetings

The app retains the browser-based Meetflow meeting experience, including WebRTC audio/video, screen sharing, notes, chat, and browser-side recording. Meeting REST endpoints and WebSocket signaling run in Express; meeting and account data are stored in MongoDB.

WebRTC needs HTTPS or localhost for camera and microphone access. STUN alone cannot traverse every firewall; reliable public calls may require a TURN service. The mesh-style demo is not designed for production rooms with 100 active video streams. Use a Selective Forwarding Unit (SFU), TURN infrastructure, and a persistent Node host for larger deployments. Serverless platforms that do not support long-lived WebSockets cannot run all meeting features.

Invite links can be shared with other registered Meetflow users. Opening an invite asks users to sign in or register before entering the room.

## Tests and checks

```powershell
npm test
npm run build
```

The existing Python test suite for the original FastAPI backend remains available with `python -m pytest`, but the MERN application is started with Node.js. The Python backend is no longer the app entry point.

## Deploying on Vercel

Vercel hosts the React/Vite frontend only. The Vercel build uses `npm ci`, `npm run build`, and `client/dist`. SPA paths such as `/forgot-password` fall back to the React entry point. API paths are not handled by a Vercel function.

Configure `VITE_API_BASE_URL` in each Vercel environment as the Render backend's HTTPS origin (scheme and hostname, with no path). A Vercel build fails when this value is missing or insecure, and the frontend refuses to send API requests to Vercel's SPA fallback. Do not put backend secrets in Vercel `VITE_*` variables. The backend allows credentialed browser requests only from exact origins in `CLIENT_ORIGIN` and the optional comma-separated `CLIENT_ORIGINS` list.

Meeting pages are served by the Render backend at `/meetings`; they are opened after sign-in. Configure `VITE_WS_URL` on Render as the backend's WSS origin if you need to override the meeting client's default same-host connection. Keep the signaling service on a single instance until meeting-room state is shared across instances.

## Deploying on Render

The repository includes a Render Blueprint in `render.yaml`. Create the Node web service from the repository root. It runs `npm ci && npm run build`, starts with `npm start`, binds to Render's `PORT` on `0.0.0.0`, and checks `/api/health`.

Set `CLIENT_ORIGIN` to the primary public Vercel frontend origin (HTTPS, no path). Add any Preview frontend origin that needs authenticated access to the comma-separated `CLIENT_ORIGINS` list using exact HTTPS origins; wildcard domains are rejected. Configure `MONGODB_URI`, separate generated `JWT_SECRET`/`OTP_SECRET`, and the SMTP values in Render. Set `VITE_WS_URL` to the Render service's WSS origin if overriding the default. Set `GOOGLE_REDIRECT_URI` to `https://<render-service-domain>/api/auth/google/callback` and register that exact URL in the Google OAuth client's authorized redirect URIs. Configure the Google client ID and secret in Render. Google login stores a validated frontend return origin through the callback and redirects only to `CLIENT_ORIGIN` or an exact `CLIENT_ORIGINS` entry.

Render Free blocks outbound TCP traffic to SMTP ports 25, 465, and 587. The existing Nodemailer service therefore requires a paid Render plan for Gmail SMTP. For a Free backend, keep email-dependent registration/reset flows unavailable until an HTTPS transactional email provider is selected and integrated; do not bypass OTP verification.

The Render service runs Express, MongoDB-backed API routes, the meeting page, and WebSocket signaling. The browser sends API requests directly to the Render origin. Credentialed CORS and secure cross-site cookies are enabled for the exact configured frontend origin. Keep the service single-instance while the room registry is held in process memory.

## Troubleshooting

- **MongoDB connection fails on Render (`ReplicaSetNoPrimary`):** confirm the Atlas cluster is running and the URI uses a MongoDB **database user** (not your Atlas website login). In Atlas, allow the Render service's outbound IP addresses in **Network Access**; if the service has changing outbound IPs, use a fixed-egress option or allow `0.0.0.0/0` only with a strong, unique database password. Update `MONGODB_URI` in Render with the current Atlas driver URI and password (URL-encode special characters), then redeploy. Do not put the URI in source control or share it in logs.
- **Email code is not sent:** verify the SMTP server, TLS port, credentials, and sender address.
- **Camera/microphone unavailable:** use a supported browser, allow device permissions, and close other apps using the camera.
- **Remote video cannot connect:** confirm both accounts are using the same invite, check the browser console, and configure TURN if needed.
- **Node cannot find a dependency:** run `npm ci` from the repository root.
