# Repository cleanup and credential exposure audit

Audit completed December 10, 2026 on `feature/beta-hardening-p0` from baseline `40bcb980a7face434230214d0ed4ac48161eb592`. This was a local cleanup and deployment rehearsal.

## Credential rotation

- The affected target was the existing local PostgreSQL 17 container `printsafe-dev-postgres`, database `printsafe_dev`, role `postgres`, published on `127.0.0.1:5432`. The PrintSafe backend used the exposed password. No other client sessions for that role were present after stopping the verified backend and watcher. Stopped clients and credential reuse in external environments remain unverified.
- A new random 256-bit password replaced the role password through PostgreSQL `ALTER ROLE` with a SCRAM verifier. Only `DATABASE_URL` changed in the private backend configuration. A fresh connection with the retired credential was rejected with SQLSTATE `28P01`, and a fresh connection with the replacement succeeded. The migration ledger matched all ten existing migration filenames. Full row fingerprints matched for shops, operators, jobs and sessions, including operator password hashes. No application rows or volumes were changed. [PostgreSQL ALTER ROLE](https://www.postgresql.org/docs/17/sql-alterrole.html)
- Redis was stopped before the change. The same container was started and returned PONG. The restarted backend reported PostgreSQL and Redis UP and listened only on loopback. The frontend login route returned HTTP 200, and the owner confirmed sign-in with an existing operator. Dashboard functionality beyond sign-in was not independently exercised against development data.
- The PostgreSQL volume already contained an initialized cluster. The configured Docker initialization variable still holds the retired value. It does not set the database password on ordinary container restart with that volume. PostgreSQL itself was not restarted during this rotation. Treat old backups, empty-volume provisioning and container replacements as separate recovery cases. Never reuse the retired password. [PostgreSQL container initialization](https://github.com/docker-library/docs/blob/master/postgres/content.md#environment-variables)

## Git exposure and disposition

The read-only scan covered 50 reachable commits and 561 unique blobs across local branches, remote-tracking refs and tags. Internal coding-tool refs, unreachable objects, forks and external credential stores were outside the scan. Checks covered private paths and recognizable credential formats. Reviewed matches outside the confirmed PostgreSQL credential were template placeholders, dynamic URLs or synthetic fixtures. A subsequent exact-value scan found neither the retired nor replacement password in the candidate snapshot. No real environment file, customer PDF, dump, log, credential file or generated dependency tree is tracked.

The historical credential appears in `backend/src/config/env.js` in `b60d003a82f8f44988d7b54c5c19f08bb568007f` and `2d8fe8feda4659bec568ef35560eab065734942b`. It was removed from the current file in `3c21cab46dc2594b77c2ee33775dadf2f3707596`. Both commits remain in local `main`, `feature/customer-upload-flow`, `feature/operator-dashboard` and `feature/beta-hardening-p0`, and tags `v0.9-backend-complete`, `v1.0-operator-dashboard` and `v1.0.0-mvp-baseline`. GitHub still advertises the affected `main`, `feature/operator-dashboard` and `feature/beta-hardening-p0` branches and the first two tags. An isolated read-only clone independently proved the ancestry of the current GitHub main tip.

The verified rotation neutralizes password authentication on the inspected cluster. Confirm any reuse with owners of other systems and rotate each match before publishing. Ignore rules and untracking cannot change history. Prefer recording the revocation and retaining shared history if every reuse is ruled out or rotated. If policy requires removal, coordinate a separately approved rewrite of affected branches and tags. A rewrite changes commit and release SHAs, disrupts signatures and pull-request references, and requires collaborator coordination to avoid restoring the old history. Forks and clones can retain copies. A new private deployment repository containing only a reviewed clean snapshot is practical if clean ancestry is required, but it does not erase exposure in the original repository and would require a deliberate release-sync workflow. [GitHub sensitive data guidance](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository)

## Repository inventory

| Classification | Decision |
| --- | --- |
| Application source | Keep backend and frontend source, lockfiles, migration history and referenced public assets. |
| Production runtime | Keep backend modules and runtime dependencies, migration and invitation tools, React dist, the PDF.js worker, decoders and JavaScript fallbacks. |
| Development and testing | Keep tests, synthetic fixture generators, scripts, source, templates and audit evidence in Git. Native Render checks out the revision and those source files remain on disk. Express allows only the built frontend asset paths. |
| Generated files | Keep local dependencies, dist, coverage, caches, spool files, crash and test artifacts outside Git. |
| Private files | Ignore real dotenv files and variants, documents, credentials, dumps, common backup paths and local tool settings. Keep environment example templates visible. |
| Confirmed obsolete | Remove `frontend/src/assets/react.svg` and `frontend/src/assets/vite.svg`, totaling 12,835 bytes. The repository reference search found no consumers. |
| Owner-controlled content | Preserve local uploads, private backups, the existing context and artifact directories, and the legacy test directory. Nothing was untracked or deleted from those locations. |

The tracked tree contains 192 files both before and after cleanup. Tracked blob size changes from 1,102,534 to 1,101,702 bytes. The old blobs remain part of history. This measurement excludes ignored files and Git object storage. New exclusions cover private storage in the repository root, dotenv variants, local secrets and backups, generated documents and spool files, diagnostics, caches, coverage, test outputs and machine-local settings. Check-ignore probes confirmed that documentation, environment examples, migrations, public assets, the Blueprint and AGENTS remain visible. Local ignore edits are preserved outside the commit, with exceptions for their broad documentation filters.

## Native Render footprint

The Blueprint keeps the repository root and native Node runtime. The post-build script runs only for Linux Render builds with physical printing disabled. It checks the built frontend and rejects source maps or redirected cleanup paths before removing the generated frontend dependency tree and the pinned SumatraPDF executable. Windows-local installs keep the printer package and binary. Backend installs still use the lockfile with dev dependencies omitted. The runtime receives one frontend build. There is no Dockerfile in this deployment path and ignore rules do not filter files from the native Git checkout. [Render repository roots](https://render.com/docs/monorepo-support)

| Measured Linux paths | Before trimming | After trimming |
| --- | ---: | ---: |
| Backend dependencies | 53,487,937 bytes | 40,843,113 bytes |
| Frontend dependencies | 320,083,324 bytes | Removed |
| Frontend build | 4,133,091 bytes | 4,133,091 bytes |
| Total of these paths | 377,704,352 bytes | 44,976,204 bytes |

The measured apparent-size reduction in these paths is 332,728,148 bytes, about 317.3 MiB. Render cache size, compressed distribution size and managed disk consumption were not measured. The native checkout still contains development sources, docs and test fixtures.

## Verification and rollback

- Backend syntax passed for 100 JavaScript files. The new build-cleanup script passed its syntax check. Frontend lint, TypeScript and the clean Linux production build passed. Linux backend runtime installation reported zero advisories. Frontend installation still reported three high entries related to the previously documented upstream `ws` advisory. Vite retained its existing config-loader and chunk-size warnings.
- After trimming, the production dependency inventory passed. The production Express smoke returned 200 for login, the liveness endpoint and both decoders, and 404 for private and missing asset paths. The PDF.js worker and fallback assets were present. The disabled printer driver was not loaded. All ten migration files and the migration and startup entry points remained available. The prior full disposable migrations and Linux readiness rehearsal remain applicable, since neither startup nor migration code changed. A database-backed production launch after trimming was not repeated.
- The updated Blueprint validated against the published Render JSON Schema. Documentation links and staged whitespace passed. The full release gate was not repeated.
- Revert this scoped cleanup commit to restore the tracked SVGs and former build recipe. That rollback reinstalls the unused dependencies and binary at the next build. Preserve the two activation-note edits. A pre-cleanup source archive and the original ignore and activation files were captured in a verified, credential-free rollback checkpoint. If credential recovery is needed, set a different fresh password through local PostgreSQL administration and update affected clients privately. Never restore the compromised password.
- Pushing the existing history requires an explicit owner decision after confirming reuse. Render remains NO-GO for customer data until managed staging, restore, retention and hosting approvals pass. [Deployment runbook](render-deployment-plan.md)
