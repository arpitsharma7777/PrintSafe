# PrintSafe
A Secure, Real-Time Print Transfer System with Automatic Data Deletion

## Status (v1.0)

- Backend MVP complete
- Multi-shop operator auth complete
- Frontend dashboard complete (Queue, History, Settings)
- PDF preview + print options (copies, page range) complete
- Session lifecycle + close/purge complete
- Unit tests for PDF utils + validators complete
- Deployment: pending (out of scope)

## Architecture

- **Backend**: Express 5 + PostgreSQL + Redis + Socket.IO + pdf-lib + pdf-to-printer
- **Frontend**: React 19 + Vite + TypeScript + Tailwind + TanStack Query + Zustand + react-pdf
- **Auth**: JWT (Bearer + httpOnly cookie) for shop operators; public session-scoped customer upload

## Quick Start

### 1. Backend

```bash
cd backend
cp .env.example .env
# set DATABASE_URL, JWT_SECRET, PUBLIC_BACKEND_URL, FRONTEND_URL
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

Default seeded operator (override via `OPERATOR_EMAIL` / `OPERATOR_PASSWORD` in `.env`):
- Email: `operator@example.com`
- Password: `change-me`

### 2. Frontend

```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```

### 3. Tests

```bash
cd backend
npm test
```

## Key Routes

| Route | Who | Purpose |
|---|---|---|
| `/` | Public | Landing |
| `/login` | Public | Operator login |
| `/dashboard/:shopSlug` | Operator | Queue / History / Settings |
| `/session/:sessionId` | Customer | Upload + file list |
| `/status/:jobId` | Public | Live job status |

## API Highlights

- `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout`
- `GET /s/:shopSlug` — QR redirect → creates session → frontend `/session/:id`
- `POST /api/jobs` — customer PDF upload (session-scoped, public)
- `GET /api/jobs` — operator queue (auth) or `?sessionId=` public list
- `GET /api/jobs/session/:sessionId` — public session file list
- `GET /api/jobs/:jobId` — public job status
- `GET /api/jobs/:jobId/preview` — operator PDF preview
- `GET /api/jobs/history` — operator history with filters/pagination
- `PATCH /api/jobs/:jobId/print` — print with `printerName`, `copies` (1–20), `pageRange`
- `PATCH /api/jobs/:jobId/delete` — soft-delete + purge file
- `PATCH /api/sessions/:sessionId/close` — close session + purge jobs/files
- `GET/PATCH /api/shops/:shopSlug/profile`, `PATCH /api/shops/:shopSlug/settings`
- `GET /api/shops/:shopSlug/qr` — QR PNG
- Socket rooms: `shop:{shopId}` with events `job:created|printing|printed|deleted|failed`

## Security Notes

- Operators authenticate; customers use short-lived session IDs from QR
- Jobs/sessions have TTL; cleanup worker + session close purge files
- JWT secret must be set in production via `JWT_SECRET`

## Out of Scope

- Deployment / production hardening
- Analytics tab
- Multi-printer routing UI beyond preferred printer setting
