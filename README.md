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

`npm run db:seed` normally creates only the local demo shop. To create a demo operator, explicitly select `NODE_ENV=development` or `test`, set `SEED_DEMO_OPERATOR=true`, and supply your own `OPERATOR_EMAIL` and `OPERATOR_PASSWORD`. Generate the demo password locally:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

The seed requires 32 bytes in canonical unpadded Base64URL form (43 characters). It rejects blanks, placeholder text, and obvious repeated or sequential byte patterns before loading the database client. The encoding check cannot establish how the bytes were generated. This policy applies to demo seeding. Rerunning the seed with an existing email preserves the existing operator and password hash. The demo seed is disabled in production.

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

From the repository root, run `node backend/tests/integration/run.js --auth` to verify startup, authentication, and seeding using the disposable PostgreSQL and Redis services. See the [Phase 00 integration setup](docs/phase-00-baseline.md#disposable-integration-checks).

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
- `PATCH /api/jobs/:jobId/print` — print with required `printerName`, `copies`, and `pageRange`
- `PATCH /api/jobs/:jobId/delete` — soft-delete + purge file
- `PATCH /api/sessions/:sessionId/close` — close session + purge jobs/files
- `GET/PATCH /api/shops/:shopSlug/profile`, `PATCH /api/shops/:shopSlug/settings`
- `GET /api/shops/:shopSlug/qr` — QR PNG
- Socket rooms: `shop:{shopId}` with events `job:created|printing|printed|deleted|failed`

### Print request settings

Send all three fields, for example `{"printerName":"Office printer","copies":1,"pageRange":"1-3,5"}`. Use the exact string `"all"` to select the entire PDF. A subset can contain one-based numbers, inclusive ranges, and comma-separated combinations. Spaces around numbers and separators are allowed. Duplicate and overlapping selections print each page once per copy in ascending document order.

`copies` must be a JSON integer from 1 through 20. Missing settings, empty selections, malformed or reversed ranges, and pages beyond the actual PDF page count return HTTP 400. Direct API callers must send both options explicitly and use a number for copies.

## Security Notes

- Operators authenticate; customers use short-lived session IDs from QR
- Jobs/sessions have TTL; cleanup worker + session close purge files
- Every backend runtime requires a provisioned `JWT_SECRET`. Generate one locally and put it in the ignored backend `.env` or the deployment secret store. Do not copy it into source or logs.

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

The value must be 64 hexadecimal characters representing 32 random bytes. The backend decodes the hex consistently for HS256 signing and verification. Format validation rejects obvious weak patterns but cannot verify how a key was generated.

`JWT_EXPIRES_IN` defaults to `12h`. Set a positive whole number of seconds (`3600`) or use `s`, `m`, `h`, or `d` (`2h`). The maximum is `7d`, limiting the lifetime of an operator token without a revocation check. Bare numbers now mean seconds. Use explicit units when migrating an existing value because the underlying JWT library previously treated bare environment strings as milliseconds. The JWT and cookie use the same lifetime, with the cookie duration converted to milliseconds for Express. Verification requires integer issuance and expiration timestamps, a lifetime of 1 second through 7 days, and zero clock-skew tolerance. Keep backend clocks synchronized. Changing the configured duration affects newly issued tokens.

When moving to this key format or rotating a key, provision the new secret consistently across backend instances and restart them. Tokens signed with the prior key or the old raw-text representation are rejected, and operators must sign in again.

Historical HTTP logs may contain previously issued authentication cookies. Treat suspected exposure as a credential incident. Restrict access to affected logs, notify the responsible security operator, and rotate the signing key across backend instances so previously issued tokens are rejected. Preserve evidence and follow the applicable log-retention policy. Do not delete logs as part of this update.

To roll back Phase 01, revert its code and documentation together, keep the explicit key configuration, and expect operators to sign in again. There is no database migration or password change to undo. Reverting can restore the insecure JWT fallback and predictable demo seed. Do not run the old demo seed during rollback or deploy an insecure rollback to production.

## Out of Scope

- Deployment / production hardening
- Analytics tab
- Multi-printer routing UI beyond preferred printer setting
