# EgyGo: Engineering & Deployment Report

## 1. Overview

EgyGo is a monorepo with two deployable parts:

| Part | Folder | Runtime | Hosting |
|---|---|---|---|
| REST API + Socket.IO | `backend/` | Node.js 22, Express 4, Socket.IO 4, Mongoose 8 | Render Web Service |
| Web app | `frontend/` | Next.js 15 (server-rendered), React 19 | Render Web Service (`next start`) |
| Database | — | MongoDB | MongoDB Atlas (free M0) |

External services: Cloudinary (images), Brevo (transactional email, HTTP API), Stripe (payments + webhook), Agora (calls), Google Gemini (AI chat), Firebase Cloud Messaging (optional push).

The frontend has 12 server-rendered routes and an `/api` rewrite, so it needs `next start`; a static export is not possible.

## 2. Changes made

### 2.1 Deployment readiness
| Area | Change | Why |
|---|---|---|
| Email | Replaced the Resend SDK with the **Brevo HTTP API** (`POST https://api.brevo.com/v3/smtp/email`, `api-key` header) in `backend/src/utils/mailer.js`. Env: `BREVO_API_KEY`, `EMAIL_FROM`, `EMAIL_FROM_NAME` (default `EgyGo`). The `resend` dependency was removed. Email templates are unchanged | HTTP instead of SMTP: Render's free plan may block outbound SMTP ports |
| Email | Without `BREVO_API_KEY` the server starts and logs a warning. In development, email content (including OTP codes and reset links) is printed to the console so flows can be tested; in production, sending fails with a clear error | Same graceful pattern as Firebase |
| Security | Removed a hard-coded email API key; `.gitignore` blocks `.env*` (except `.env.example`) and service-account JSON files | Secrets only come from env vars |
| Security | OTP codes are logged to the console and returned in the register response **only when `NODE_ENV=development`** (previously always, including production) | On a public deployment anyone could otherwise verify an email address they don't own |
| Firebase | `firebase.js` reads `FIREBASE_SERVICE_ACCOUNT` (raw JSON or base64) **or** `FIREBASE_PROJECT_ID`/`FIREBASE_CLIENT_EMAIL`/`FIREBASE_PRIVATE_KEY`; if missing or invalid: a warning, push disabled, no crash. `notificationService` skips push when disabled | Previously the server crashed without Firebase vars |
| CORS / proxy | `FRONTEND_URL` accepts a comma-separated list (REST and Socket.IO); `app.set("trust proxy", 1)` | Several frontend origins; correct client IPs for rate limiting on Render |
| AI chat | `gemini-2.5-flash` tried first (older preview models kept as fallbacks) | Retired preview models slowed the first reply |
| Data | `npm run seed` (`src/seed/seedPlaces.js`) and `backend/data/` (27 governorates, 307 places), idempotent | Fresh databases were empty |
| Frontend | Fallback backend URL changed from a dead host to `http://localhost:5001` | A missing env var fails visibly in development |
| Config | `backend/.env.example`, `frontend/.env.example`, `render.yaml` | Documented configuration and a Blueprint |
| Cleanup | Removed stale files and personal data from Postman collections | Public repository hygiene |

### 2.2 Bug fixes (minimal)
| Bug | Fix | Files |
|---|---|---|
| **Password reset and change-password never worked**: the new password was hashed twice (service + User model `pre('save')` hook) | Pass the plain password to `updatePassword`; the model hashes it once | `backend/src/services/authService.js`, `backend/src/repositories/userRepository.js` |
| Wrong email/password on login returned **500** | Returns **401** "Invalid email or password" | `authService.js` |
| Wrong current password on change-password returned **500** | Returns **400** "Current password is incorrect" (the user is logged in, so not 401) | `authService.js` |
| Change-password from the profile page always failed with **404**: the modal sent `POST`, the API is `PUT` | The modal uses `PUT` | `frontend/src/components/modals/ChangePasswordModal.jsx` |
| No web page for password reset; the email linked to a missing `/reset-password`; "Forgot password?" was a dead `#` link | New `/reset-password` page in the login-modal style: without a token it requests the reset email, with `?token=` it sets a new password. "Forgot password?" in the login modal opens it | `frontend/src/app/(auth)/reset-password/page.jsx` (+ `reset-password.module.css`), `frontend/src/app/components/LoginModal.jsx` |

## 3. Local verification (against MongoDB Atlas, no Brevo key → console fallback)

| Check | Result |
|---|---|
| `npm run seed` | ✅ 27 governorates, 307 places (idempotent) |
| Backend starts without Firebase, Stripe or Brevo keys | ✅ Clear warnings, no crash |
| `GET /health`, `/api/provinces` (27), `/api/places` (307), `/api-docs` | ✅ |
| Register → OTP printed to console (dev) → verify → login → `/api/auth/me` | ✅ |
| Login with a wrong password | ✅ 401 "Invalid email or password" |
| Change password: wrong current → 400; correct → 200; login with the new password | ✅ |
| Forgot password → reset link printed to console (points to `FRONTEND_URL/reset-password?token=…`) → reset → old password 401 → new password logs in | ✅ |
| Reset with an invalid token | ✅ Rejected (HTTP 500, see §4) |
| Socket.IO: valid JWT connects, invalid JWT rejected | ✅ |
| CORS: allowed origin passes (REST + Socket.IO), unknown origin blocked, comma-separated list honoured | ✅ |
| Firebase config: none / raw JSON / base64 / three vars / invalid | ✅ Enabled only with valid credentials, never crashes |
| Frontend `npm run build` and `next start`: all main routes 200 (including `/reset-password` with and without a token), unknown route 404, `/api` rewrite → backend, server-rendered pages show live data | ✅ |
| AI chat `POST /api/chat` | ✅ (database answers; Gemini needs `GEMINI_API_KEY`) |

Not testable without real keys: real email delivery via Brevo, Cloudinary uploads, Stripe checkout/webhook, Agora calls, Gemini answers, push. The new reset page was verified by build, routing and the API flow, not by visual browser testing.

## 4. Known issues (not changed)
1. An **invalid or expired reset token** returns HTTP 500 (the message is "Invalid token"); the reset page still shows a friendly "link invalid or expired" message.
2. `forgot-password` in **production** returns 500 if email sending fails, but 200 for unknown emails. During an email outage this reveals whether an account exists.
3. The "Resend code" link on the OTP screen is a placeholder (`alert(...)`); the API endpoint `/api/auth/resend-otp` exists.
4. The auth rate limit is strict: 5 requests per 15 minutes per IP, shared by register/login/forgot/reset.
5. The FAQ collection used by the AI chat starts empty (answers fall through to database search and Gemini).
6. `backend/package.json` scripts `seed:trips` and `test:e2e*` point to a `scripts/` folder that is not in the repository.
7. Mongoose logs duplicate-index warnings (harmless).

## 5. Deploying on Render

### 5.1 Services (from `render.yaml`)

| Service | Type | Root | Build | Start | Health check | Plan / region |
|---|---|---|---|---|---|---|
| `egygo-api` | Web Service (Node 22) | `backend` | `npm ci --omit=dev` | `npm start` | `/health` | Free / Frankfurt |
| `egygo-web` | Web Service (Node 22) | `frontend` | `npm ci && npm run build` | `npm start` | `/` | Free / Frankfurt |

Free plan: services sleep after ~15 minutes idle (the first request takes 30–60 s); 512 MB RAM per service; 750 free instance-hours per workspace per month, shared by both services.

### 5.2 Environment variables
URLs assume the default service names. If Render adds a suffix (e.g. `egygo-api-abcd`), use the real URLs everywhere below.

**egygo-api**

| Variable | Required | Value / source |
|---|---|---|
| `MONGO_URI` | ✅ startup | MongoDB Atlas → Connect → Drivers (include the database name) |
| `JWT_SECRET` | ✅ startup | Generated by the Blueprint |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | ✅ startup | Cloudinary Console → Dashboard → API Keys |
| `FRONTEND_URL` | ✅ | `https://egygo-web.onrender.com` (also used for links in emails) |
| `BREVO_API_KEY` | ✅ for email | Brevo → SMTP & API → **API Keys** → Generate (an API key, not the SMTP key) |
| `EMAIL_FROM` | ✅ for email | A sender verified in Brevo (Senders, Domains & Dedicated IPs → Senders) |
| `EMAIL_FROM_NAME` | preset | `EgyGo` |
| `STRIPE_SUCCESS_URL` | ✅ for payments | `https://egygo-web.onrender.com/my-trips/{tripId}/payment/success?session_id={CHECKOUT_SESSION_ID}` (keep both placeholders literally) |
| `STRIPE_CANCEL_URL` | optional | Leave empty → `FRONTEND_URL/trips/{tripId}/payment/cancel` (exists and redirects to the trip) |
| `STRIPE_SECRET_KEY` | payments | Stripe Dashboard → Developers → API keys (test mode: `sk_test_…`) |
| `STRIPE_WEBHOOK_SECRET` | payments | Stripe webhook endpoint signing secret (§5.4) |
| `AGORA_APP_ID`, `AGORA_APP_CERTIFICATE` | calls | console.agora.io → project (App ID + Token mode) |
| `GEMINI_API_KEY` | AI chat | aistudio.google.com → Get API key |
| `FIREBASE_SERVICE_ACCOUNT` | optional | Firebase service-account JSON (one line or base64) |

**egygo-web** (baked in at build time: redeploy after changing)

| Variable | Required | Value |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | ✅ | `https://egygo-api.onrender.com` (no `/api`) |
| `NEXT_PUBLIC_SOCKET_URL` | ✅ | `https://egygo-api.onrender.com` |
| `NEXT_PUBLIC_BASE_URL` | ✅ | `https://egygo-web.onrender.com` |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY`, `NEXT_PUBLIC_MAPBOX_TOKEN` | optional | Map providers |

### 5.3 Steps
1. MongoDB Atlas: M0 cluster, database user, Network Access `0.0.0.0/0`, copy the URI. Run `npm run seed` once from `backend/` with `MONGO_URI` set.
2. Render → New → Blueprint → select this repository (branch `main`) → fill in the variables → Apply.
3. Confirm the real service URLs. If they differ from the defaults, update `FRONTEND_URL`, `STRIPE_SUCCESS_URL` and the three `NEXT_PUBLIC_*` variables, then redeploy `egygo-web` with **Clear build cache & deploy**.

### 5.4 Stripe webhook
Stripe Dashboard → Developers → Webhooks → Add endpoint `https://egygo-api.onrender.com/webhook/stripe` (no `/api`). Events: `checkout.session.completed`, `payment_intent.succeeded`. Copy the signing secret into `STRIPE_WEBHOOK_SECRET`; **Send test event** → expect 200.

### 5.5 Live checklist
1. `https://egygo-api.onrender.com/health` → 200; `/api/provinces` → 27 items; `/api-docs` loads.
2. `https://egygo-web.onrender.com` loads; `/Governorate/cairo` shows places; deep links reload without 404.
3. Browser DevTools: no CORS errors; `socket.io` requests succeed.
4. Register → OTP email arrives (Brevo) → verify → log in. A wrong password shows "Invalid email or password".
5. Log in → **Forgot password?** → email arrives → link opens `/reset-password` → set a new password → log in with it.
6. Profile → change password → log in with the new password.
7. Create a trip → select a guide → real-time chat → call (allow mic/camera).
8. Stripe test card `4242 4242 4242 4242` → success page → trip paid; webhook log 200.
9. Upload an image (Cloudinary); ask the AI assistant a question.
10. Render logs: no startup warnings for features you configured.

## 6. Security notes
- No secrets are stored in this repository; all credentials are environment variables.
- Keep `NODE_ENV=production` on Render: OTP codes are then neither logged nor returned by the API.
- Use Stripe **test** keys for demonstrations.
