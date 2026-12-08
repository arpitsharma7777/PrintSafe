# December 6, 2026 audit issue tracker

Baseline commit `ef7158211141f6ed62bbaf98bead5f64295c69f7` on `feature/beta-hardening-p0`. Phase 00 establishes the development and test baseline. Each issue is open until its assigned phase supplies a fix and verification evidence.

| ID | Severity | Finding | Code anchor | Status |
|---|---|---|---|---|
| PS-01 | Critical | JWT signing fallback and preset seed credentials | [Auth configuration](../backend/src/config/auth.js), [seed](../backend/db/seed.js#L4), [live regression checks](../backend/tests/integration/auth-checks.js) | RESOLVED |
| PS-02 | High | Shop authorization can resolve a different shop from the update target | [Shop authorization](../backend/src/middleware/auth.middleware.js#L50), [shop updates](../backend/src/modules/shop/shop.repository.js#L52) | RESOLVED |
| PS-03 | High | Credentialed CORS and browser mutation protections | [Express](../backend/src/app.js#L26), [auth cookies](../backend/src/modules/auth/auth.routes.js#L9) | RESOLVED |
| PS-04 | High | Operator session and socket revocation | [Revocation ledger](../backend/db/migrations/007_operator_session_revocations.sql), [operator session checks](../backend/src/modules/auth/operatorSessions.js), [socket authorization](../backend/src/socket/socket.js) | RESOLVED |
| PS-05 | High | Public job and shop metadata exposure | [Job routes](../backend/src/modules/jobs/jobs.routes.js#L48), [job columns](../backend/src/modules/jobs/jobs.model.js#L3) | RESOLVED |
| PS-06 | High | Customer session cancellation authority | [Session routes](../backend/src/modules/session/session.routes.js#L64) | RESOLVED |
| PS-07 | High | Missing limits on public request paths | [Login](../backend/src/modules/auth/auth.routes.js#L19), [QR route](../backend/src/modules/shop/shop.routes.js#L30) | RESOLVED |
| PS-08 | High | Vulnerable public backend dependencies | [Backend lockfile](../backend/package-lock.json) | PARTIAL |
| PS-09 | Medium | Frontend and build dependency advisories | [Frontend lockfile](../frontend/package-lock.json) | PARTIAL |
| PS-10 | High | Upload, preview, and print session eligibility | [Job service](../backend/src/modules/jobs/jobs.service.js#L60), [preview controller](../backend/src/modules/jobs/jobs.controller.js#L73), [session transaction](../backend/src/modules/session/session.repository.js#L50) | RESOLVED |
| PS-11 | High | PDF validation and processing bounds | [PDF utils](../backend/src/modules/jobs/pdfUtils.js#L11), [upload limits](../backend/src/middleware/upload.middleware.js#L55) | RESOLVED |
| PS-12 | High | Invalid print options can submit the full document | [Range parser](../backend/src/modules/jobs/pdfUtils.js#L29), [print service](../backend/src/modules/jobs/jobs.service.js#L164) | RESOLVED |
| PS-13 | High | Print attempt durability and duplicate copies | [Spool submission](../backend/src/modules/jobs/jobs.service.js#L187) | RESOLVED |
| PS-14 | High | Deletion races and printer-lock ownership | [Failure update](../backend/src/modules/jobs/jobs.repository.js#L88), [printer lock](../backend/src/modules/printer/printer.service.js#L51) | RESOLVED |
| PS-15 | High | Purge confirmation, retry, and retention | [Purge service](../backend/src/modules/cleanup/purge.service.js), [migration 006](../backend/db/migrations/006_document_purges.sql), [recovery and rollback](../README.md#document-removal) | RESOLVED |
| PS-16 | High | Per-shop printer authorization | [Printer routes](../backend/src/modules/printer/printer.routes.js#L9), [printer validation](../backend/src/modules/jobs/jobs.service.js#L118) | RESOLVED |
| PS-17 | High | PDF preview API and worker version mismatch | [Preview component](../frontend/src/features/queue/components/PdfPreviewDialog.tsx#L11), [frontend lockfile](../frontend/package-lock.json) | RESOLVED |
| PS-18 | Medium | API validation, error responses, and stream handling | [Preview stream](../backend/src/modules/jobs/jobs.controller.js#L72), [error handler](../backend/src/middleware/errorHandler.middleware.js#L3) | RESOLVED |
| PS-19 | Medium | Schema constraints and legacy migration assumptions | [Migration runner](../backend/db/migrate.js#L25), [legacy backfill](../backend/db/migrations/003_add_shop_id_to_sessions.sql#L1) | RESOLVED |
| PS-20 | Medium | Queue, event, and cleanup scalability | [Queue and history queries](../backend/src/modules/jobs/jobs.model.js#L54), [cleanup worker](../backend/src/modules/cleanup/cleanup.worker.js#L10) | RESOLVED |
| PS-21 | Medium | Customer cancellation and job status accuracy | [Live status](../frontend/src/pages/LiveStatusPage.tsx#L204), [customer cancel](../frontend/src/pages/SessionEntryPage.tsx#L150) | RESOLVED |
| PS-22 | Medium | Dashboard shop context and real-time identity | [Queue page](../frontend/src/pages/QueuePage.tsx#L33), [socket provider](../frontend/src/sockets/SocketProvider.tsx#L6) | RESOLVED |
| PS-23 | Medium | Responsive layout, keyboard access, and progress feedback | [Dashboard layout](../frontend/src/pages/QueuePage.tsx#L202), [upload control](../frontend/src/components/shared/UploadDropzone.tsx#L113) | RESOLVED |
| PS-24 | Medium | Frontend bundle size and overlapping code paths | [Router](../frontend/src/router.tsx#L1), [job model](../backend/src/modules/jobs/jobs.model.js#L189) | RESOLVED |
| PS-25 | Medium | Integration and release coverage | [Backend tests](../backend/tests/), [frontend scripts](../frontend/package.json#L6), [release gate](../scripts/verify.js) | RESOLVED |
| PS-26 | High | Deployment, readiness, shutdown, and recovery | [Server entry point](../backend/src/server.js#L14), [Redis config](../backend/src/config/redis.js#L13), [lifecycle](../backend/src/serverLifecycle.js) | RESOLVED |
| PS-27 | Low | Documentation and configuration drift | [README](../README.md), [previous baseline](../AUDIT_BASELINE.md), [frontend README](../frontend/README.md), [link check](../scripts/checkDocs.js) | RESOLVED |

## Phase 01 acceptance

**Phase 01: PASS. Independent acceptance: APPROVED.** The owner approved PS-01 resolution and the local Phase 01 commit. Phase 01.1 corrected response-cookie logging, weak demo seed password validation, missing JWT lifetime claims, and fixture shutdown. Phase 01.2 stabilized the live auth stage and verified three consecutive successful runs. Phase 01.3 verified the final implementation.

| Final verification | Result |
|---|---|
| Backend tests and JavaScript syntax | `npm test` exited `0` with 49 passed, 0 failed, 0 skipped, and 0 cancelled. All 64 backend JavaScript files passed `node --check`. |
| Standard disposable integration | Exit `0`. Fresh PostgreSQL applied and recorded migrations 001–005. Authenticated Redis returned `PONG`. Conflicting inherited test settings did not affect either connection. |
| Live authentication and demo seed | Exit `0`. The auth stage took 31.411 seconds, and the full run took 50.604 seconds. REST and Socket.IO passed 17 token rejection cases each, including mandatory claim and retired-key checks. JWT and cookie lifetimes matched. All 19 rejected seed configurations produced zero writes. Valid synthetic seeding succeeded, and repeat seeding preserved the existing operator and password hash. |
| Docker-backed lifecycle matrix | Controlled fixture startup failure and auth execution timeout each returned the expected exit `1`. A Windows console Ctrl+C during an active auth request returned `130`. Owned processes exited and opened ports were released before supporting containers were removed. Project containers, networks, volumes, and temporary directories were gone afterward. Unrelated sentinels survived. |
| Frontend and repository review | Lint, both TypeScript checks, and production build exited `0`. The credential scan and tracked and untracked whitespace checks passed. Existing cookie security flags were preserved. |

Deployments require a provisioned 32-byte JWT key represented as 64 hexadecimal characters, consistent across backend instances. Keep backend clocks synchronized because JWT claim validation has zero clock-skew tolerance. Key changes require operator reauthentication. Treat suspected historical credential exposure under the applicable incident and retention procedures. [Configuration and rollout](../README.md#security-notes)

Native POSIX signal delivery was not verified on Windows. Power loss or uncatchable termination can prevent in-process cleanup. Use the project-scoped recovery procedure for resources with verified ownership. The pre-existing `printsafe-test-CbOeMa` directory was preserved because its ownership could not be established. [Disposable integration recovery](phase-00-baseline.md#interruptions-and-recovery)

## Phase 05 and Phase 05.1 acceptance

**Phase 05 and Phase 05.1: PASS. Independent acceptance: APPROVED.** The owner approved PS-10 resolution. PostgreSQL determines session eligibility before upload staging, at publication and print claim, and at preview admission. Session closure and expiry share the session row lock with publication and print claims. Preview closes the PDF handle on success, response preparation failure, stream failure, and disconnect. Inline responses encode Unicode filenames with an ASCII fallback. Creation and session close or expiry notifications use the existing event names and payloads and follow the order of committed changes within one backend process.

| Verification | Result |
|---|---|
| Isolated PS-10 backend and syntax | Exit `0`. 56 tests passed with 0 failures, skips, or cancellations. All 67 applicable JavaScript files passed syntax checks. The checkout used the committed Phase 01 baseline with only the 17 PS-10 files applied. |
| Consecutive disposable lifecycle runs | Both exited `0` and passed all nine scenario groups. The supervised stages took 6.581 and 6.481 seconds, and the full runs took 28.011 and 25.246 seconds. The tests verified upload and print races, preview eligibility, ordered Socket.IO notifications, and rollback behavior. |
| Standard and Phase 01 auth integration | Both exited `0` in the isolated checkout. PostgreSQL recorded migrations 001–005 and authenticated Redis returned `PONG`. Live authentication, token and cookie lifetime checks, retired-key rejection, and demo seeding passed. |
| Prior independent regression evidence | The combined working tree passed 58 backend tests, including the two connectivity tests outside PS-10. Frontend lint, both TypeScript checks, and the production build exited `0` in Phase 05. Frontend source and dependencies are unchanged. |
| Owned-resource cleanup | All four isolated projects left zero containers, networks, volumes, or temporary directories. Owned fixture processes exited and their ports closed. The isolated checkout was removed. |

Notification ordering is limited to one backend process. Cross-process ordering and durable replay after restart are outside PS-10. Lost commit acknowledgements and forced termination during publication were not verified. PostgreSQL transactions and filesystem cleanup are separate. Durable print recovery and purge retries remain open under their assigned issues.

## Phase 06 acceptance

**Phase 06 complete within the PS-12 scope. Independent acceptance: APPROVED.** The print route previously treated malformed or empty selections as all pages, clamped range endpoints, and coerced some invalid copy counts. The queue could also reuse settings from another job. The API now requires `pageRange` and `copies` explicitly. Use `"all"` for the entire document, or specify one-based pages and inclusive ranges. Subset endpoints must fit the actual PDF before a job is claimed. Duplicate and overlapping selections print each page once per copy in ascending document order. `copies` must be a JSON integer from 1 through 20. Invalid settings return HTTP 400. Queue print, retry, and preview each send their own settings. [Print request settings](../README.md#print-request-settings)

| Verification | Result |
|---|---|
| Backend and syntax | The final `npm test` run exited `0` with 62 passed and zero failures, skips, or cancellations. The independent focused rerun passed all 11 tests. All 70 backend JavaScript syntax checks passed. The change from 63 to 62 tests reflects consolidation of six parser tests into five. Valid behavior and unrelated assertions remain covered. |
| Disposable integration | Standard and authentication runs exited `0`. PostgreSQL recorded migrations 001 through 005 and authenticated Redis returned `PONG`. Two consecutive extended lifecycle runs passed all 14 groups each. The fake printer verified page identity, order, and exactly 20 submissions at the copy limit. Invalid settings produced zero submissions, extract writes, or print notifications, preserved the source and pending state, and allowed a corrected request. |
| Frontend and independent browser review | ESLint, both TypeScript configurations, and the production build passed. With a matching worker served only by the fixture, headless Chrome verified inline rejection, actual browser page-count preference, Current Page and custom payloads, and isolation between print and retry actions. |

Direct API callers must now send an explicit `pageRange` and an integer `copies` value. Omitting either option or sending a copy count as a string returns HTTP 400.

**PS-17 was open at Phase 06 acceptance.** Isolated baseline and current stock builds both reproduced `Unknown action from worker: test`. The PDF.js API is version `6.3.289` and the stock worker is `6.4.299`. Matching-worker browser verification covered the print controls in the fixture. Stock-build PDF preview was broken at that point.

An entirely missing HTTP body, invalid settings on an already `FAILED` job, and an injected extract-write failure still lack dedicated regression cases. Physical printer execution remains unverified. Integration submissions used a fake printer.

## Phase 07, 07.1, and 07.2 acceptance

**Phase 07 complete within the PS-15 scope. Independent acceptance APPROVED.** Logical deletion, session closure and expiry, and eligible print settlement record durable document purge obligations in the same database transaction. Removal follows commit. The purge worker processes bounded batches and makes at most six unlink attempts, with durable claim and restart recovery. Managed-path checks, recorded file identity, and filesystem guards protect active uploads, extracts, and print sources. Bounded database-backed reconciliation replaces the old startup scan. A missing-owner obligation can proceed with matching durable identity and verified absence of live references. Migration 006 enforces the purge state and outcome combinations. The frontend reports logical unavailability and distinguishes it from physical removal. [Document removal](../README.md#document-removal)

Phase 07.1 added bounded diagnostics for Docker child exit, cancellation, fixture startup, restart, and cleanup while preserving existing deadlines. Phase 07.2 corrected the duplicate-submission path after a purge-write or settlement failure. Accepted or uncertain submissions retain a protected PRINTING claim when settlement fails. Acknowledged settlement commits PRINTED and its purge obligation together before emitting the ordered notification.

| Verification | Accepted result |
|---|---|
| Independent backend and syntax checks | Normal parallel backend suite passed 75/75 and JavaScript syntax passed 73/73, both exit `0`. |
| Consecutive standard lifecycle runs | Both exited `0` in 51.03 and 60.08 seconds. Each passed 28/28 groups, comprising 14 baseline, nine existing purge, and five targeted groups, including controlled backend restart recovery. |
| Independent targeted probe | Exit `0`. An injected purge write failure returned HTTP 500 and preserved the source and PRINTING claim. Retry and deletion returned HTTP 409. Accepted fake-printer submissions stayed at one before and after retry. Missing-owner recovery reached COMPLETE with REMOVED on attempt two, and the unmatched sentinel survived. Seven invalid PostgreSQL cases were rejected with constraint violations. |
| Migration and services | Fresh migrations 001 through 006 and disposable upgrade from 001 through 005 passed. Both schemas accepted 17 valid transitions and rejected 20 invalid combinations. Existing synthetic records survived the upgrade. Authenticated Redis returned PONG. Phase 01 authentication and demo-seed regression passed. Migration 006 remained absent from the persistent development database. |
| Frontend | ESLint, both TypeScript checks, the production build, and stock-build PDF preview passed. The Phase 07.2 review reused this evidence after confirming the frontend inputs were unchanged. |
| Rollback and resources | All 73 SHA-256 checks across eleven snapshots passed. Owned disposable containers, networks, volumes, temporary directories, and fixture and browser processes were absent after verification. Development PostgreSQL, its persistent volume, and the pre-existing legacy temporary directory were preserved. |

Protected PRINTING claims can require authorized manual review. Full durable print-attempt evidence and automated recovery remain within PS-13. Adapter acceptance confirms submission. Physical output and exactly-once printing lack a guarantee. Artifacts with insufficient ownership evidence remain preserved for authorized review. Ordinary unlink provides no forensic-erasure guarantee. Abrupt termination can require ownership-verified recovery. Portable path checks depend on a private storage root and have limits against external path replacement. [Recovery and rollback](../README.md#failed-or-abandoned-cleanup)

Phase 16 test-infrastructure observations remain open. They include intermittent fixture readiness timeouts, a historical credential-log timeout, a historical Compose child exit 130 with unconfirmed cause, a historical socket test stall, and a readiness diagnostic milestone that can be missed around fixture shutdown. Successful independent reruns support PS-15 acceptance while the causes of the historical intermittent failures remain unconfirmed.

## Phase 11A acceptance

**Phase 11A complete within the PS-17 scope. Independent acceptance approved.** React-PDF 11.0.0 used its nested PDF.js 6.3.289 API, while the preview dialog loaded the top-level 6.4.299 worker. The frontend now pins `pdfjs-dist` to exact `6.3.289`. npm deduplicates React-PDF and the locally bundled worker to that installation. React-PDF remains at 11.0.0, and unrelated resolved versions and integrity entries, including the optional canvas packages, match the baseline.

The preview dialog retains its same-module local worker initialization. `suspense={false}` enables existing inline loading and explicit generic decode feedback. Independent browser checks verified recovery after HTTP 410 and corrupt PDF responses, successful navigation, actual page count overriding stale metadata, reopening, and switching jobs.

| Verification | Result |
|---|---|
| Clean installation | Independent offline `npm ci` installed 253 packages and exited `0`. The lockfile hash matched before and after. `npm ls react-pdf pdfjs-dist --all` exited `0` in the isolated and project workspaces and showed one PDF.js installation. |
| Actual browser rendering | Headless Chrome on Windows passed in Vite development and with the unmodified stock build. Both used API 6.3.289 and fetched a local 6.3.289 worker at `/node_modules/pdfjs-dist/build/pdf.worker.min.mjs` in development and `/assets/pdf.worker.min-Dswkl-cV.mjs` in production. Neither mode used worker substitution. Canvas sampling verified a red first page at 360 x 540 and green second page at 360 x 225. A different job rendered distinct pages and dimensions. |
| PS-12 compatibility | Both modes captured the expected custom range with 20 copies, Current Page `2` with one copy, and queue Print and Retry each with `all` and one copy. Blank, malformed, and out-of-bounds selections sent zero print requests. |
| Backend and frontend regressions | Final backend suite passed 62/62, exit `0`. Independent preview tests passed 5/5, and all 70 backend syntax checks passed. Standard disposable PostgreSQL and Redis, Phase 01 authentication, and all 14 extended Phase 05/06 lifecycle groups passed. Frontend ESLint, both TypeScript checks, and the production build exited `0`. |

The complete before-and-after npm advisory records matched, including affected packages and dependency paths. Both reports contained 27 findings, with one critical, 15 high, and 11 moderate. Neither PDF.js nor React-PDF appeared in either report. The existing findings remain unresolved under PS-09. This comparison covers advisory parity for these lockfiles. A broader assessment of frontend dependency security remains open.

The late-fetch blob URL cleanup gap remains unresolved. Browser coverage used synthetic PDFs in headless Chrome on Windows. Cross-browser and cross-platform compatibility are only partially covered, and physical printer execution remains unverified. Future React-PDF or PDF.js changes must preserve API-worker compatibility. The existing PS-12 coverage gaps remain for an entirely missing HTTP body, invalid settings on an already `FAILED` job, and an injected extract-write failure.

## Batch 1 dependency stabilization

Backend production audit returned zero findings after the compatible updates. The backend development watcher now uses Node watch mode on the supported Node version. The full backend audit and both frontend audits still report one upstream advisory, GHSA-37g9-w4hg-h9qr, across three npm package entries. An upstream Socket.IO client dependency constraint still selects an affected Node `ws` version. No dependency override or client downgrade was applied. PS-08 and PS-09 remain PARTIAL. [Verification and limitations](audit-verification.md#batch-1)

## Batch 2 security and privacy acceptance

PS-02 scopes shop writes and history to canonical authenticated shop IDs. PS-03 enforces the configured browser origins for CORS, mutations, and Socket.IO. PS-05 allowlists public responses and moves full shop settings behind operator authorization. PS-06 requires a cancellation grant or authenticated shop ownership. PS-07 adds limits at public entry points. PS-11 bounds PDF processing before publication and print. PS-22 verifies operator identity before showing dashboard data and reconnects Socket.IO on identity changes.

PS-04 persists token-specific revocation and enforces socket expiry and revalidation. Final verification passed 86 backend tests and 85 JavaScript syntax checks. Disposable authentication verified revocation across restart. Both consecutive lifecycle runs passed 29 groups, including tenant boundaries, authorized cancellation, and purge recovery. Frontend checks and stock-build browser workflows passed in the earlier accepted Batch 2 commit. [Verification and limitations](audit-verification.md#batch-2)

## Batch 3 print and data reliability acceptance

PS-13 and PS-14 record attempt ownership, acknowledged copies, and unresolved dispatch in PostgreSQL. An unresolved job remains protected. PS-16 filters each shop's printer inventory and checks the same policy before submitting. PS-18 validates history filters and job IDs and returns safe HTTP errors. PS-19 serializes migrations and validates the legacy schema and ownership mapping before adoption. Migration 008 is additive. Adapter acceptance is the completion boundary verified by this application. [Verification and limitations](audit-verification.md#batch-3)

## Batch 4 UI and performance acceptance

PS-20 bounds expiry discovery, adds queue and history index support, and coalesces shop-specific cache refreshes. PS-21 uses API responses for authoritative customer status and retains status after expiry. PS-23 adds mobile layout support, a keyboard upload control, and progress driven by actual transferred bytes. PS-24 splits route and PDF code, aborts obsolete preview requests, and cleans up preview object URLs. [Verification and limitations](audit-verification.md#batch-4)

The pre-Batch 5 Chrome regression check reverified PS-02, PS-04, PS-10, PS-20, PS-22, and PS-24 behavior on a migrated disposable stack. The frontend restored operator sessions from the HttpOnly cookie, preserved History and Settings URLs, and recovered the authorized queue after reconnect. The running development stack still requires a separate rollout. [Verification and local prerequisites](audit-verification.md#operator-workflow-regression-before-batch-5)
