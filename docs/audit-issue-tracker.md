# December 6, 2026 audit issue tracker

Baseline commit `ef7158211141f6ed62bbaf98bead5f64295c69f7` on `feature/beta-hardening-p0`. Phase 00 establishes the development and test baseline. Each issue is open until its assigned phase supplies a fix and verification evidence.

| ID | Severity | Finding | Code anchor | Status |
|---|---|---|---|---|
| PS-01 | Critical | JWT signing fallback and preset seed credentials | [Environment](../backend/src/config/env.js#L13), [seed](../backend/db/seed.js#L40) | Open |
| PS-02 | High | Shop authorization can resolve a different shop from the update target | [Shop authorization](../backend/src/middleware/auth.middleware.js#L50), [shop updates](../backend/src/modules/shop/shop.repository.js#L52) | Open |
| PS-03 | High | Credentialed CORS and browser mutation protections | [Express](../backend/src/app.js#L26), [auth cookies](../backend/src/modules/auth/auth.routes.js#L9) | Open |
| PS-04 | High | Operator session and socket revocation | [Auth routes](../backend/src/modules/auth/auth.routes.js#L19), [socket handshake](../backend/src/socket/socket.js#L94) | Open |
| PS-05 | High | Public job and shop metadata exposure | [Job routes](../backend/src/modules/jobs/jobs.routes.js#L48), [job columns](../backend/src/modules/jobs/jobs.model.js#L3) | Open |
| PS-06 | High | Customer session cancellation authority | [Session routes](../backend/src/modules/session/session.routes.js#L64) | Open |
| PS-07 | High | Missing limits on public request paths | [Login](../backend/src/modules/auth/auth.routes.js#L19), [QR route](../backend/src/modules/shop/shop.routes.js#L30) | Open |
| PS-08 | High | Vulnerable public backend dependencies | [Backend lockfile](../backend/package-lock.json) | Open |
| PS-09 | Medium | Frontend and build dependency advisories | [Frontend lockfile](../frontend/package-lock.json) | Open |
| PS-10 | High | Upload, preview, and print session eligibility | [Job service](../backend/src/modules/jobs/jobs.service.js#L58), [job claim](../backend/src/modules/jobs/jobs.repository.js#L73) | Open |
| PS-11 | High | PDF validation and processing bounds | [PDF utils](../backend/src/modules/jobs/pdfUtils.js#L11), [upload limits](../backend/src/middleware/upload.middleware.js#L55) | Open |
| PS-12 | High | Invalid print options can submit the full document | [Range parser](../backend/src/modules/jobs/pdfUtils.js#L29), [print service](../backend/src/modules/jobs/jobs.service.js#L164) | Open |
| PS-13 | High | Print attempt durability and duplicate copies | [Spool submission](../backend/src/modules/jobs/jobs.service.js#L187) | Open |
| PS-14 | High | Deletion races and printer-lock ownership | [Failure update](../backend/src/modules/jobs/jobs.repository.js#L88), [printer lock](../backend/src/modules/printer/printer.service.js#L51) | Open |
| PS-15 | High | Purge confirmation, retry, and retention | [File deletion](../backend/src/modules/jobs/jobs.service.js#L47), [cleanup](../backend/src/modules/cleanup/cleanup.service.js#L20) | Open |
| PS-16 | High | Per-shop printer authorization | [Printer routes](../backend/src/modules/printer/printer.routes.js#L9), [printer validation](../backend/src/modules/jobs/jobs.service.js#L118) | Open |
| PS-17 | High | PDF preview API and worker version mismatch | [Preview component](../frontend/src/features/queue/components/PdfPreviewDialog.tsx#L11), [frontend lockfile](../frontend/package-lock.json) | Open |
| PS-18 | Medium | API validation, error responses, and stream handling | [Preview stream](../backend/src/modules/jobs/jobs.controller.js#L72), [error handler](../backend/src/middleware/errorHandler.middleware.js#L3) | Open |
| PS-19 | Medium | Schema constraints and legacy migration assumptions | [Migration runner](../backend/db/migrate.js#L25), [legacy backfill](../backend/db/migrations/003_add_shop_id_to_sessions.sql#L1) | Open |
| PS-20 | Medium | Queue, event, and cleanup scalability | [Queue and history queries](../backend/src/modules/jobs/jobs.model.js#L54), [cleanup worker](../backend/src/modules/cleanup/cleanup.worker.js#L10) | Open |
| PS-21 | Medium | Customer cancellation and job status accuracy | [Live status](../frontend/src/pages/LiveStatusPage.tsx#L204), [customer cancel](../frontend/src/pages/SessionEntryPage.tsx#L150) | Open |
| PS-22 | Medium | Dashboard shop context and real-time identity | [Queue page](../frontend/src/pages/QueuePage.tsx#L33), [socket provider](../frontend/src/sockets/SocketProvider.tsx#L6) | Open |
| PS-23 | Medium | Responsive layout, keyboard access, and progress feedback | [Dashboard layout](../frontend/src/pages/QueuePage.tsx#L202), [upload control](../frontend/src/components/shared/UploadDropzone.tsx#L113) | Open |
| PS-24 | Medium | Frontend bundle size and overlapping code paths | [Router](../frontend/src/router.tsx#L1), [job model](../backend/src/modules/jobs/jobs.model.js#L189) | Open |
| PS-25 | Medium | Integration and release coverage | [Backend tests](../backend/tests/), [frontend scripts](../frontend/package.json#L6) | Open |
| PS-26 | High | Deployment, readiness, shutdown, and recovery | [Server entry point](../backend/src/server.js#L14), [Redis config](../backend/src/config/redis.js#L13) | Open |
| PS-27 | Low | Documentation and configuration drift | [README](../README.md), [previous baseline](../AUDIT_BASELINE.md), [frontend README](../frontend/README.md) | Open |
