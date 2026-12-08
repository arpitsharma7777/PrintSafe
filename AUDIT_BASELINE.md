# PrintSafe Audit Baseline

> **Historical snapshot (2026-10-05).** This document preserves the pre-hardening starting point. It is not current status. The `12/12` result and the P0/P1 findings below describe the baseline, not the current branch. See [the issue tracker](docs/audit-issue-tracker.md), [progress](docs/audit-progress.md), and [verification record](docs/audit-verification.md) for current findings and evidence.

**Date:** 2026-10-05  
**Branch:** `feature/beta-hardening-p0`  
**Purpose:** Preserve verified working state and record audit findings before hardening work.

---

## Verification Results (Baseline)

| Check | Result |
|---|---|
| Backend unit tests (`npm test`) | **12/12 pass** |
| Frontend lint (`npm run lint`) | **Clean** |
| Frontend build (`npm run build`) | **Success** (tsc + vite) |
| Backend app load + listen | **OK** |
| Database migrations (`db:migrate`) | **All applied** (001 baseline + 002–005) |
| Redis | **Optional** — PostgreSQL-only fallback when down |

---

## Product Direction

PrintSafe remains a **secure print-transfer system** (QR → temp session → no-login PDF upload → operator queue → print → auto-delete), not a generic file-share.

- Local disk storage under `backend/uploads/sessions/{id}/` is intentional (preview, page count, Windows spooler path, deferred print).
- Multi-shop is implemented at the DB/API layer.
- Redis is optional in dev; PostgreSQL is the source of truth.
- S3 is **not** implemented and is not claimed as done in current docs.

**Verdict:** Correct direction. Hardening required; no architectural pivot.

---

## Audit Findings (Prioritized)

### P0 — Critical

| ID | Issue | File | MVP Blocker | Status |
|---|---|---|---|---|
| P0-1 | Socket.IO `join` was unauthenticated; any client could join any `shop:{id}` room and receive job events | `backend/src/socket/socket.js` | **YES** | **FIXED** (Phase 1) — JWT handshake, DB-derived `shop_id`, own-room join only, no global emit |

### P1 — High

| ID | Issue | File | MVP Blocker |
|---|---|---|---|
| P1-1 | Upload checks `expires_at` only, not `session.status === 'ACTIVE'`; closed sessions with future TTL still accept uploads | `backend/src/modules/jobs/jobs.service.js` | **YES** |
| P1-2 | `JWT_SECRET` falls back to known default; no production startup guard | `backend/src/config/env.js` | YES for shared/prod |
| P1-3 | CORS `origin: true` + credentials reflects any origin; Socket.IO `origin: "*"` | `backend/src/app.js`, `socket.js` | YES for beta/prod |
| P1-4 | ~~Socket events broadcast globally if `shopId` resolves null (`io.emit`)~~ | `backend/src/socket/jobSocket.js` | ~~**YES**~~ **FIXED** (Phase 1) |
| P1-5 | No rate limit on login or public session/job reads | auth/session/jobs routes | NO (beta) |
| P1-6 | Orphan-file reconcile runs only at process startup, not periodically | `server.js` vs `cleanup.worker.js` | Soft for MVP |

### P2 — Medium

| ID | Issue | File |
|---|---|---|
| P2-1 | Public job/session APIs expose `storage_key` | `jobs.repository.js` / public DTOs |
| P2-2 | JWT also stored in `localStorage` (XSS risk despite httpOnly cookie) | `frontend/src/store/authStore.ts` |
| P2-3 | No security headers (helmet/CSP) | `app.js` |
| P2-4 | PDF load fully into memory; no page/CPU caps beyond 10MB | `pdfUtils.js` |
| P2-5 | Dashboard does not enforce URL slug matches operator shop | `QueuePage.tsx` |
| P2-6 | `markJobFailed` has no status guard | `jobs.repository.js` |
| P2-7 | Error handler may return non-operational `err.message` | `errorHandler.middleware.js` |

### P3 — Low

| ID | Issue |
|---|---|
| P3-1 | Test PDFs / QR PNG / `artifact_link` noise in working tree |
| P3-2 | LiveStatus DELETED state shows “Printing Completed” |
| P3-3 | Upload progress is simulated, not real XHR |
| P3-4 | README overstates socket isolation / deletion guarantees |

---

## Lifecycle Baseline (What Works)

| Path | Behavior |
|---|---|
| Successful print | Source file unlinked after PRINTED |
| Operator delete | Soft-delete + file purge |
| Session close | Jobs DELETED + files/dir purged |
| Session TTL | Cleanup worker every 60s expires + purges |
| Failed print | File kept for retry until TTL/close |
| Crash / partial upload | Orphans cleaned on next startup reconcile |

**Deletion guarantee:** Reliable for normal + TTL/close paths. Weaker on crash-orphans until periodic reconcile is added.

---

## Multi-Shop Isolation Baseline

| Layer | Status |
|---|---|
| PostgreSQL queries | Scoped by `sessions.shop_id` / `operators.shop_id` |
| REST preview/print/delete/history | `requireJobShopAccess` / `requireShopAccess` |
| Socket rooms | **NOT secure (P0-1)** |

---

## Exit Criteria Status

| Criterion | Status |
|---|---|
| Existing application runs successfully | Met |
| Existing tests pass | Met (12/12) |
| Baseline commit/tag available | Met (this document + tag) |
| No feature additions | Met |

---

## Recommended Next Actions

1. ~~Authenticate Socket.IO join; scope rooms to `operator.shop_id`.~~ **Done (Phase 1)**
2. Reject uploads when `session.status !== 'ACTIVE'`.
3. ~~Remove global `io.emit` fallback; drop events with null shopId.~~ **Done (Phase 1)**
4. Production guard for `JWT_SECRET`; allowlist CORS origins.
5. Strip `storage_key` from public job/session responses.
6. Add integration tests for remaining P1 items (upload session status, CORS).

### Phase 1 Socket Isolation (Implemented)

- Handshake: JWT from `auth.token` or `Authorization: Bearer`; invalid token → connection rejected.
- Missing token → anonymous socket; cannot join any shop room.
- `shop_id` loaded from operators table via JWT `sub` — never trusted from client join payload.
- Auto-join only `shop:{operator.shop_id}`; foreign `join` → `join:error`.
- `emitToShop` requires shopId; null → drop event (no `io.emit`).
- Tests: `backend/tests/socketIsolation.test.js` (10 cases).

---

*This baseline is a snapshot for regression comparison. It does not claim production readiness.*
