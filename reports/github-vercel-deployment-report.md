# Meetflow GitHub and Vercel Deployment Report

**Final status: MEETFLOW — DEPLOYMENT INCOMPLETE**

## Repository architecture

- Frontend entry: `client/src/main.jsx`; Vite root is `client/`; build output is `client/dist/`.
- Express entry: `server/src/index.js`; production start is `npm start` (`node server/src/index.js`). It connects Mongoose, serves the React build and meeting pages, and hosts the WebSocket server.
- MongoDB connection/model setup: `server/src/database.js` and `server/src/models.js`.
- Authentication: `server/src/auth.js`, mounted at `/api/auth`; Google OAuth uses `google-auth-library`. Callback path: `/api/auth/google/callback`.
- SMTP: Nodemailer in `server/src/delivery.js`.
- Real-time signaling: `ws` server in `server/src/index.js`; `app/static/app.js` sends WebRTC offers, answers, and ICE candidates over WebSocket.
- Assets: static meeting assets are in `app/static/`. Meeting recordings are recorded in the browser and downloaded locally. No server upload endpoint was found.
- Vercel routing currently sends `/api`, `/static`, and `/meetings` to `api/index.js`, a serverless Express function. This does not provide the persistent WebSocket endpoint the meeting client requires.
- `render.yaml` defines a persistent Node service, health check `/api/health`, `npm ci && npm run build`, and `npm start`.

## System, dependencies, tests, and build

- Node.js `v22.18.0`; npm `11.6.2`; Git `2.55.0.windows.3`; Python `3.14.5` (legacy app only).
- `npm ls --depth=0` succeeded; lockfile version 3 contains 247 package entries.
- `npm test`: **11 passed, 0 failed**.
- `npm run build`: passed with Vite 6.4.5; output contains `client/dist/index.html` and two static assets.
- Vercel build: passed with `npm ci` and `npm run build`; npm installed 195 packages and reported 0 vulnerabilities. Vercel's initial auto-detection also installed the legacy Python requirements. Adding `installCommand: "npm ci"` to `vercel.json` stopped that in the final build attempt. Vercel documents this field as an override for the default install command ([Vercel `vercel.json` reference](https://vercel.com/docs/project-configuration/vercel-json)).
- Non-blocking Vercel build warnings: unknown npm config `cache-dir`, an esbuild install-script notice, and the broad Node engine range `>=20`.

## GitHub

- Authenticated GitHub account: `akshaynaidu123`.
- Private repository created and configured as `origin`: [github.com/akshaynaidu123/Meetflow](https://github.com/akshaynaidu123/Meetflow).
- `main` was pushed normally at commit `db20af7` (`Prepare Meetflow for production deployment`). The `vercel-preview` branch was pushed normally at `6fdf9e3` (`Restrict Vercel builds to the Node lockfile`). No force push or history rewrite was used.
- The previously configured remote was `navya869/meetflow0`. It is public, and the authenticated account has no admin permission there. It remains configured locally as `public-upstream` and was not modified.
- High-confidence credential scans found no MongoDB credential URI, Google OAuth secret pattern, GitHub token, cloud key, or private key in tracked source or reachable history. `.env` is ignored and absent from both commits. `.env.example` contains documented replacement placeholders only.
- The legacy SQLite database has 118 meeting rows and 29 note rows. Only table names and row counts were read. The local file remains intact; its removal from the current repository tree is committed to the new private repository. Its data remains in the preserved Git history. The original public `navya869/meetflow0` repository still contains the database in its public history because this account lacks permission to change that repository's visibility.
- `.venv` and Python bytecode were removed from the current repository tree while remaining on disk locally. No tracked `node_modules`, uploaded files, or recording media were found.
- Previously exposed MongoDB and Gmail credentials must be rotated directly with their providers. They were not reused or copied to Vercel/Render.

## Vercel

- Authenticated Vercel account: `akshaynaidu123`; project: [`meetflow`](https://vercel.com/akshaynaidu123s-projects/meetflow).
- Vercel is linked to the private GitHub repository. Project root is `.`, framework is Vite, build command is `npm run build`, and output directory is `client/dist`.
- The project currently reports Git production branch `main`. Vercel's Git documentation says deployments from the configured production branch are Production and other branches are Preview ([Vercel Git deployments](https://vercel.com/docs/git)). Despite that, four deployment attempts from `main`/`vercel-preview`, including one using `--target preview`, were reported by Vercel inspection as `target=production` and assigned production aliases.
- All four deployments were deleted immediately. `vercel ls meetflow` reports no deployments; the last deployment URL and the project alias both return HTTP 404. **There is no active Preview URL and no active Production deployment.** The unexpected target behavior must be resolved in Vercel settings/support before another deployment attempt.
- The deployment page and API were not tested in a browser because no safe Preview deployment remained available.

## Backend and environment configuration

The persistent Render service has not been created. Until it exists there is no backend URL to route Vercel API and WebSocket traffic to, and no hosted MongoDB, SMTP, OAuth, WebSocket, or WebRTC workflow has been verified. A Vercel serverless function cannot replace the persistent signaling server.

Set these only on the backend host: `NODE_ENV`, `PORT`, `CLIENT_ORIGIN`, `MONGODB_URI`, `JWT_SECRET`, `OTP_SECRET`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI`. Do not expose backend credentials through Vite variables.

The exact Google callback endpoint is `/api/auth/google/callback`. After a safe Preview URL exists, set the authorized JavaScript origin to that URL's origin and the redirect URI to `<preview-origin>/api/auth/google/callback`. No URL is guessed here.

## Commands used

```text
npm ls --depth=0
npm test
npm run build
git push -u origin main
git push -u origin vercel-preview
vercel login
vercel link --yes --project meetflow
vercel git connect https://github.com/akshaynaidu123/Meetflow.git
vercel deploy --target preview --logs --yes
vercel inspect <deployment-url>
vercel rm <deployment-id> --yes
```

## Remaining blockers

1. Ask the owner of the old public `navya869/meetflow0` repository to make it private or remove its exposed database history; this authenticated account has no admin access there. No history rewrite was performed.
2. Resolve why Vercel assigns CLI and Git-triggered work to Production even when a non-production branch and explicit Preview target are used. Do not push to `main` or retry a deployment until Vercel confirms the target behavior.
3. Rotate the previously exposed MongoDB and Gmail credentials, then configure fresh values in the hosting dashboard. Do not send them in chat.
4. Create the Render service, configure its backend environment, and obtain its actual URL. Configure Vercel API routing and meeting WebSocket connections for that persistent host.
5. Once Vercel can create a true Preview, verify HTTPS, SPA refresh, API health, MongoDB, email OTP, OAuth, WebSocket, WebRTC, and camera/screen-sharing workflows. No Production deployment was approved or left active.
