# PrintSafe
A Secure, Real-Time Print Transfer System with Automatic Data Deletion

## Status (v1.0)

- Backend MVP complete
- Multi-shop operator auth complete
- Frontend dashboard complete (Queue, History, Settings)
- PDF preview + print options (copies, page range) complete
- Session lifecycle with tracked document removal
- Backend unit and disposable integration checks; frontend lint, typecheck, and build gates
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

Set `FRONTEND_URL` and `PUBLIC_BACKEND_URL` to the externally visible HTTP or HTTPS URLs. The API and browser Socket.IO handshake allow exactly those origins. Browser writes must use an allowed origin. CLI and server clients can send writes without an Origin header by using bearer authentication without the operator cookie.

Public limits per client IP include 15 sign-in attempts per 15 minutes, 120 public reads or cancellation requests per minute, and 30 QR image requests per minute. QR session creation shares the existing session creation limit. Rate limits use Redis when connected and fall back to per-process memory during outages. Express uses the direct peer IP unless trusted proxy handling is explicitly configured for the deployment.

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

### 4. Release verification

Run the shared release gate from the repository root:

```bash
node scripts/verify.js
```

It checks backend JavaScript syntax, the backend test suite, and frontend lint, TypeScript, and the production build. Add `--integration` to append two consecutive disposable upload-lifecycle passes:

```bash
node scripts/verify.js --integration
```

The integration passes require a local Docker Engine and Compose with the cached `postgres:17` and `redis:7.4` images. They use generated credentials, a fake printer, and a synthetic PDF, and they never submit a physical print job. See the [audit verification record](docs/audit-verification.md) for the current gate outcomes and known limits.

## Key Routes

| Route | Who | Purpose |
|---|---|---|
| `/` | Public | Landing |
| `/login` | Public | Operator login |
| `/dashboard/:shopSlug` | Operator | Queue / History / Settings |
| `/session/:sessionId` | Customer | Upload + file list |
| `/status/:jobId` | Public | Live job status |

## Invite a shop owner

Shop registration is closed by default. Before enabling the pilot, back up the target database, review any case- or whitespace-equivalent operator emails, and apply migration `010_shop_registration_invites.sql` with `npm.cmd run db:migrate` from `backend`. The migration stops if existing operator emails collide after normalization. Resolve the conflicting identities with the affected operators before retrying. The migration keeps existing emails, hashes, and shop assignments.

Set `SHOP_REGISTRATION_MODE=invite` in the backend environment and restart the backend. An explicit mode overrides `SHOP_REGISTRATION_ENABLED`. When the mode is omitted, the legacy flag `true` selects invite mode. An unset flag, `disabled`, or an invalid explicit mode closes registration. `SHOP_INVITATION_TTL_HOURS` defaults to `24` and accepts whole hours from `1` to `168`. Changes affect newly issued invitations. The frontend reads the effective mode through `GET /api/auth/register`. Existing operator login works while registration is closed.

Run the invitation commands from `backend` with the intended `DATABASE_URL`. Use a new output file in a private directory with an administrator-only ACL on Windows. The CLI creates files exclusively and requests mode `0600` on POSIX.

```powershell
node db/shop-invites.js create owner@example.com --out 'C:\Private\shop-invitation.txt'
node db/shop-invites.js list
node db/shop-invites.js revoke '<invitation-id>'
```

The receipt shows the invite ID and expiry. The list shows at most the latest 100 IDs and timestamps. Share the code directly from the private file with the intended owner, then remove the file. Sending a code to an invited owner does not establish email ownership. Expired, revoked, redeemed, and email-mismatched codes all receive the same rejection. Registration allows five attempts per source IP in 15 minutes. Redis shares the count across instances, with the existing per-process fallback during Redis outages.

The owner enters the code, name, shop name, email, and password at `/register` and signs in through the normal login page. Setup opens the existing shop settings. The owner can save profile details and finish setup while printer assignment is pending. A host administrator must add printer assignments to `SHOP_PRINTER_ALLOWLIST` for the new shop UUID and restart the backend. Shop operators can only save authorized printer preferences. Their public QR link works without an operator account.

`POST /api/auth/register` accepts `invitationCode`, `ownerName`, `shopName`, `email`, and `password`. The pilot accepts ASCII email addresses and Unicode owner and shop names. Passwords require at least 12 characters and at most 72 UTF-8 bytes. The browser confirms the password before submission. Success returns HTTP 201, and the owner signs in through the regular login page.

To roll back enrollment, set `SHOP_REGISTRATION_MODE=disabled` and restart the backend. Before reverting to the invite-only release, also set the legacy `SHOP_REGISTRATION_ENABLED=false`. Keep migration 010 and its uniqueness index in place so previously created shops and accounts can still sign in. Revoke unused invitations if their access should end and remove any remaining invite files.

### Local public registration

For a controlled local pilot, run the backend on a loopback interface with PostgreSQL at migration 010 and Redis available. Set the following in `backend/.env` and restart the backend.

```dotenv
NODE_ENV=development
SHOP_REGISTRATION_MODE=public
```

Public mode accepts the same registration fields without `invitationCode`. Owners sign in normally and can set up their shop while a printer assignment is pending. The backend accepts public signup only when both ends of the socket are loopback addresses and `NODE_ENV` is explicitly `development` or `test`. Keep the pilot off tunnels and reverse proxies that could relay outside traffic over loopback.

Public signup allows five attempts per IP in 15 minutes and 20 attempts shared across the Redis instance in 24 hours. Both checks run before password hashing. Registration returns a temporary-unavailability response if Redis cannot enforce the limits. Counters constrain creation within a window. They are neither a lifetime shop quota nor durable across loss of Redis state. Email ownership is unverified. Email verification and stronger abuse controls, including durable quotas and monitoring, are prerequisites for unrestricted internet-facing registration. [Mode design and verification](docs/shop-registration-modes.md)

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
- `PATCH /api/jobs/:jobId/delete` — mark the job deleted and queue file removal
- `PATCH /api/sessions/:sessionId/close` — close the session and queue eligible document removal. Customers send the new session's `data.cancellationGrant` as `X-PrintSafe-Cancel`. An authenticated operator may close a session in their own shop.
- `GET /api/shops/:shopSlug/profile` and `GET /api/shops/by-id/:shopId/profile` — public shop directory summary
- `GET /api/shops/:shopSlug/operator-profile`, `PATCH /api/shops/:shopSlug/profile`, `PATCH /api/shops/:shopSlug/settings` — operator's own shop
- `GET /api/shops/:shopSlug/qr` — QR PNG

Uploads must be readable, unencrypted PDFs of at most 10 MB and 500 pages. PrintSafe validates the document before publication and checks the source again before printing. Each backend process runs up to two PDF workers at a time with a ten-second deadline per task.

QR session creation passes the cancellation grant in the frontend URL fragment. The browser removes it from the address bar and keeps it in that tab's session storage. Treat the grant as a credential. Public session reads and job status links omit it. Sessions opened before deployment or key rotation remain closable by their shop operator.
- Socket rooms: `shop:{shopId}` with events `job:created|printing|printed|deleted|failed`

### Print request settings

Send all three fields, for example `{"printerName":"Office printer","copies":1,"pageRange":"1-3,5"}`. Use the exact string `"all"` to select the entire PDF. A subset can contain one-based numbers, inclusive ranges, and comma-separated combinations. Spaces around numbers and separators are allowed. Duplicate and overlapping selections print each page once per copy in ascending document order.

`copies` must be a JSON integer from 1 through 20. Missing settings, empty selections, malformed or reversed ranges, and pages beyond the actual PDF page count return HTTP 400. Direct API callers must send both options explicitly and use a number for copies.

Set `SHOP_PRINTER_ALLOWLIST` to a JSON object keyed by shop UUID. Each value is an array of approved Windows printer names. All backend instances sharing a spooler must use the same assignments and printer names. Shops without assignments see an empty inventory and cannot submit jobs. A shop's preferred printer setting does not grant access.

### Print attempt evidence

Apply migration `008_print_attempts.sql` before starting this backend. Each print claim reserves its printer in PostgreSQL and records the next copy before calling the adapter. The attempt counts acknowledgements and keeps any in-flight copy explicit. The existing API status `PRINTED` means every copy was accepted by the printer adapter and settlement committed. Check the printer for physical output.

Authorized operators can inspect the last 50 records at `GET /api/jobs/:jobId/print-attempts`. A failed job is eligible for an operator-initiated retry only after a recorded `NOT_SUBMITTED` outcome. Failed legacy jobs without evidence and unresolved `PRINTING` jobs require review. A `REVIEW` attempt preserves the acknowledged count and any in-flight copy. An abandoned owner with no release timestamp continues to reserve the printer after restart.

Before clearing abandoned ownership, an authorized administrator must quiesce all PrintSafe writers for that spooler, confirm the exact attempt owner has stopped, and reconcile spooler evidence. Release only that attempt's printer reservation while preserving its job and evidence. Keep unresolved jobs protected from reprints and deletion. A controlled rollback must keep migration 008 and keep older print writers disabled while unresolved work or abandoned ownership exists.

### Legacy database adoption

The migration runner serializes writers and checks that pre-ledger sessions and jobs match migration 001 before recording it. Migration 003 can map populated legacy sessions only to the existing `abc-digital-prints` shop. Verify that this is the correct owner of all legacy sessions before setting `PRINTSAFE_APPROVE_LEGACY_SHOP_BACKFILL=abc-digital-prints` for that migration command. Seek an ownership-preserving import plan for mixed or unknown legacy data.

## Document removal

Apply additive migration `006_document_purges.sql` before starting this backend version. Printing, logical deletion, and session closure do not confirm physical removal. The cleanup worker records `REMOVED` when unlink succeeds and `ALREADY_ABSENT` when it verifies the managed path has no file. An ordinary unlink does not perform forensic secure erasure.

The worker runs once a minute, takes up to 20 due artifacts per tick, and makes at most six removal attempts per artifact. Retry delays are 1, 5, 15, 60, and 240 minutes. A durable claim lasts two minutes and a filesystem guard prevents overlapping removal while a worker holds the path. When PostgreSQL cannot record a known unstarted claim, a token-specific receipt lets a later worker refund its reservation. If both records are unavailable, preserve the uncertainty. A failed or uncertain final attempt stops automatic removal. Recovery can still record confirmed absence. Completed and failed records are retained without automatic expiry so operators can review the outcome.

Session expiry discovery processes up to 100 active sessions per sweep. The worker advances by expiry timestamp and ID, then wraps after a short batch. A failed session can be revisited on the next pass without blocking discovery of later sessions. Migration 009 adds indexes for expiry discovery, active shop sessions, and job ordering.

Keep `backend/uploads`, including `.staging` and `.purge-locks`, on a local volume writable only by the app and authorized operators. The worker refuses redirected directories, symbolic links, junctions, hard-linked files, and changed file identities. Portable path checks do not defend against a local user who can replace paths concurrently. Preserve storage permissions and use one managed root per installation.

The online reconciliation pass considers at most 20 terminal database records per tick. It enqueues only verified published sources with a known terminal record, no live references, and a minimum age of 24 hours. Known purge obligations have no discovery-age delay. Unmatched files, untracked staging and extract remnants, unknown legacy paths, and artifacts with uncertain ownership remain in place.

### Failed or abandoned cleanup

Through authorized database access, identify the obligation by its job or session ID and inspect `state`, `last_outcome`, `error_code`, and `attempt_count` in `document_purges`. Stop all writers, workers, and active printer operations before reviewing a stale guard, unmatched file, or uncertain final attempt. Verify the managed root, exact relative artifact, file identity, and live database references. A guard file is keyed by SHA-256 of the artifact kind, a colon, and its canonical key. Clear only a guard proven abandoned, after confirming its owning operations have stopped. Avoid live aliases and recursive deletion. If ownership is established, an authorized operator can remove the exact file under quiescence and record the evidence. With absence verified, an authorized maintenance transaction can mark that exact failed record COMPLETE with outcome ALREADY_ABSENT and set its completion timestamp. Preserve its attempt count and clear its last error. Escalate unverifiable cases and preserve the artifact.

### Protected print claims and missing owner records

A job can remain PRINTING when the printer adapter may have accepted a submission and database settlement has not been confirmed. An ordinary retry or deletion cannot clear that claim. An authorized operator must reconcile available spooler evidence with the job and its purge obligation before approving a new submission or resolving the claim. Acknowledged application settlement records the adapter result and schedules cleanup. It does not confirm physical output or guarantee exactly-once printing.

A durable source obligation can proceed after its owner records are removed only when it still has a recorded matching file identity and no live references. Without a session row, the worker briefly takes non-waiting shared locks on sessions, then jobs, during the eligibility check and unlink transaction. Contention defers the work. Preserve unmatched files and obligations with insufficient evidence for authorized review.

### Rollback

Quiesce writers, workers, and printers before restoring the prior application files. Keep migration 006 and its outstanding obligations. Preserve a record of pending, retrying, failed, and uncertain work before switching code. The previous startup scanner had unsafe removal behavior; keep it disabled or keep the old application stopped until the storage owner approves a verified quiesced recovery procedure. Restoring code cannot undo applied database constraints, accepted printer submissions, or file removal.

## Security Notes

Operator logout persists revocation for the presented credentials. Other sign-ins stay active. Apply migration 007 before starting the backend. The serving process disconnects the revoked session's sockets immediately. Established connections also close at token expiry and recheck PostgreSQL on a 15-second schedule with a five-second check deadline. Remote-process revocations, operator deactivation, and reassignment are enforced by that refresh for idle sockets. Sign-out returns a failure if PostgreSQL cannot confirm revocation.

For a rollback to backend code that predates revocation, retain the additive table and rotate the JWT signing key before reopening traffic. Require operators to sign in again. Earlier backend versions ignore the revocation ledger.

- Operators authenticate; customers use short-lived session IDs from QR
- The session TTL defaults to 15 minutes. Eligible file removal is tracked separately from session and job status.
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
