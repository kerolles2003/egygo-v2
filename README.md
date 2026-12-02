# EgyGo

Graduation project (team project) — Tenth of Ramadan Higher Technological Institute.

## My role

_TODO: describe your contribution here._

## About

EgyGo is a tourism platform for Egypt. Tourists explore all 27 governorates and their archaeological sites, entertainment, hotels and events, then book a trip with a verified local tour guide. Tourist and guide coordinate through real-time chat and an in-app voice/video call, the guide accepts, and the tourist pays online. An Arabic AI assistant answers questions about places, and admins review guide applications and manage content.

## Architecture

```mermaid
flowchart LR
  U[Browser] -->|HTTPS| FE["frontend/ — Next.js 15 (React 19)"]
  FE -->|REST /api/*| BE["backend/ — Node.js, Express, Socket.IO"]
  FE <-->|WebSocket| BE
  FE -->|RTC media| AG[(Agora)]
  BE --> DB[(MongoDB)]
  BE --> CL[(Cloudinary — images)]
  BE --> ST[(Stripe — payments)]
  ST -->|webhook| BE
  BE --> RS[(Brevo — email)]
  BE --> GM[(Google Gemini — AI chat)]
  BE --> FB[(Firebase — push notifications)]
```

| Part | Stack |
|---|---|
| `frontend/` | Next.js 15, React 19, TanStack Query, Formik/Yup, Bootstrap, socket.io-client, Agora RTC |
| `backend/` | Express 4, Socket.IO 4, Mongoose 8, JWT auth, Joi validation, Swagger docs (`/api-docs`) |
| Data | MongoDB; 27 governorates and ~300 places seeded from `backend/data/` |

## Run locally

Requirements: Node.js 20+ and a MongoDB database (local or MongoDB Atlas).

```bash
# Backend  -> http://localhost:5001  (API docs: /api-docs)
cd backend
npm ci
cp .env.example .env     # fill in the required values
npm run seed             # load governorates and places (safe to re-run)
npm run dev

# Frontend -> http://localhost:3000
cd frontend
npm ci
cp .env.example .env.local
npm run dev
```

All variables are documented in `backend/.env.example` and `frontend/.env.example`.

## Deployment

`render.yaml` is a Render Blueprint with two Node web services (`egygo-api` and `egygo-web`). The database is MongoDB Atlas. Secrets are entered in the Render dashboard and never committed. See `REPORT.md` for the full deployment guide.
