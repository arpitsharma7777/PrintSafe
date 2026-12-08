# Phase 00 development baseline

The starting point was `feature/beta-hardening-p0` at `ef7158211141f6ed62bbaf98bead5f64295c69f7` with a clean working tree. The scope covers development and test setup. See the [audit issue tracker](audit-issue-tracker.md) for PS-01 through PS-27.

## Runtime and configuration

| Area | Requirement and local observation |
|---|---|
| Node.js and npm | Verified Node.js `22.15.0` and npm `10.9.2`. On the Node 22 line, the frontend's locked Vite, ESLint, and PDF.js packages require at least `22.13.0` in combination. |
| PostgreSQL | The application requires PostgreSQL and its first migration enables `pgcrypto`. The configured database endpoint was loopback port `5432` and returned `ECONNREFUSED`. |
| Redis | Redis is optional for basic startup and needed for cache and shared rate-limit checks. The configured Redis endpoint was loopback port `6379` and returned `ECONNREFUSED`. |
| Windows printing | Live printing uses `pdf-to-printer` with a local Windows spooler and an installed printer and driver. The spooler service was running. Printer discovery and physical output were NOT VERIFIED. |
| Container runtime | No native PostgreSQL or Redis service or process was detected. Docker CLI was unavailable. A permitted `wsl --list --verbose` reported no installed distributions. No software or images were installed or pulled. |

The local backend `.env` had `PORT`, `DATABASE_URL`, `REDIS_URL`, `FRONTEND_URL`, `SESSION_TTL_MINUTES`, `SESSION_RATE_LIMIT_WINDOW_MS`, `SESSION_RATE_LIMIT_MAX`, `JOB_RATE_LIMIT_WINDOW_MS`, and `JOB_RATE_LIMIT_MAX`. The example also lists `NODE_ENV`, `PUBLIC_BACKEND_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `OPERATOR_EMAIL`, and `OPERATOR_PASSWORD`, which were absent from the inspected local file. Normal shared environments need an explicit `JWT_SECRET` and the correct public origins. The last two keys apply to the optional demo seed.

The local frontend `.env` had `VITE_API_URL`, `VITE_WS_URL`, `VITE_DEFAULT_SHOP_SLUG`, and `VITE_APP_URL`. The last key was documented in the example but had no current frontend source consumer. Vite also reads `VITE_API_PROXY` from the process environment for its development proxy. No local environment values are recorded here.

## Verification record

| Check | Actual result |
|---|---|
| Backend `npm test` before Phase 00 edits | Exit `0`. 22 passed, 0 failed, 0 skipped. |
| Backend `npm test` with the Phase 00 tests | Exit `0`. 26 passed, 0 failed, 0 skipped. |
| Frontend `npm run lint` | Exit `0`, no diagnostics. |
| Frontend `tsc -p tsconfig.app.json --incremental false --noEmit` | Exit `0`. |
| Frontend `tsc -p tsconfig.node.json --incremental false --noEmit` | Exit `0`. |
| Frontend `npm run build` | Exit `0` in a temporary checkout of frontend files with existing dependencies and without the repository frontend `.env`. Vite transformed 2,076 modules and finished in 4.52 s. Main JS was 1,202.43 kB (364.72 kB gzip), the PDF worker was 1,264.34 kB, and CSS was 68.53 kB (12.25 kB gzip). Vite warned about chunk size, an ineffective dynamic import, and Browserslist data six months old. |
| Phase 00 static checks | Node syntax checks and whitespace checks passed. PyYAML parsed the Compose file and confirmed both services declare dynamic loopback ports and temporary storage. The tracker contains exactly 27 open entries. |
| Disposable integration runner | Exit `1`. `Docker CLI is unavailable. Integration checks did not run.` Live Compose, migrations, and Redis PING are NOT VERIFIED. |

The audit's pre-existing PDF preview failure, mobile dashboard overflow, dependency findings, and other open issues remain in the tracker. The preview API and worker were previously resolved as PDF.js `6.3.289` and `6.4.299`, respectively. Phase 00 did not rerun the browser audit or registry advisory scans.

## Disposable integration checks

Use a local Docker Engine 28 or newer with Docker Compose that supports `--wait`. The `postgres:17` and `redis:7.4` images must already be available locally. From the repository root, run:

```text
node backend/tests/integration/run.js
```

The runner checks the Docker context and pins the verified local endpoint. It checks for locally cached images, confirms the generated project name has no resources, and starts Compose with `--pull never`. Both services bind to allocated loopback ports and use temporary container filesystems. PostgreSQL preflight checks the fresh database name and role. The migration command and ledger check then use the same generated connection settings. Redis is checked with an authenticated PING. [Docker Compose startup options](https://docs.docker.com/reference/cli/docker/compose/up) · [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/)

### Environment isolation

The runner uses a separate child process for PostgreSQL preflight, migrations, ledger verification, and Redis. Each receives a minimal OS environment and only its generated connection settings. Inherited PostgreSQL variables, including `PGOPTIONS`, `PGHOST`, `PGHOSTADDR`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `PGSERVICE`, `PGSERVICEFILE`, `PGPASSFILE`, and `PGSSLMODE`, are excluded. The runner also excludes inherited `DATABASE_URL`, `REDIS_URL`, and Node preloads from those children. Docker additionally receives the OS paths and Docker configuration it needs, including Windows plugin-discovery paths. Compose uses an explicit empty env file and generated test credentials. The repository and global environment files are left untouched. The recovery record contains no connection credentials.

### Interruptions and recovery

Ctrl+C sends a supported console `SIGINT` on Windows. On POSIX, `SIGINT` and `SIGTERM` request cleanup. The runner waits for the active bounded command to finish, skips later checks, and uses one teardown path for completion, caught failures, and interruptions. It returns `130` for a completed `SIGINT` cleanup or `143` for a completed `SIGTERM` cleanup. A cleanup failure returns `1` and keeps the recovery directory. Teardown checks the project, component, and per-run owner labels before removing exact container and network IDs. An unexpected project volume or ownership mismatch stops teardown. [Node.js signal behavior](https://nodejs.org/download/release/latest-jod/docs/api/process.html#signal-events)

Forced termination, Windows programmatic process kills, host shutdown, and power loss can prevent in-process cleanup. Once the original runner has exited and Docker is available, select the same local Docker context and run the following from the repository root using the exact absolute recovery directory printed by the run.

```text
node backend/tests/integration/run.js --recover "<printed absolute recovery directory>"
```

Recovery checks the original PID, directory identity, context, endpoint, and ownership labels. The `recovery.lock` file in that directory prevents overlapping recovery commands. If recovery itself was forcibly terminated, confirm that the PID recorded in `recovery.lock` is gone before removing just that file from the verified recovery directory and retrying. If the original PID is still in use or the record is missing or fails validation, leave the resources in place until their ownership can be confirmed. From a stable directory, use the exact recorded project label to list containers, networks, and volumes and confirm they are absent after recovery. The runner never uses a global prune or removes a Docker volume.

The runner does not start `backend/src/server.js` or invoke seed scripts. Future HTTP integration tests that write PDFs should run the app from an isolated backend copy in OS temporary storage with fixture-only connection settings and a generated test JWT secret. Use that copy's own upload directory and inject the fake driver before any app or printer imports. The production server entry point starts cleanup work at boot.

## PDF and printer fixtures

The fixture helper generates a two-page PDF with synthetic page labels in a newly allocated OS temporary directory. The fake driver is installed into the current Node process before the printer service loads. Its fixed printer inventory and recorded calls let tests verify the target printer, page count, and request count. Tests fail if the adapter or service is already loaded. Use a separate test process per fake driver instance.

The four Phase 00 regression cases cover local Docker context restrictions, separate loopback port validation, temporary directory cleanup after an error, and synthetic PDF dispatch through the fake printer. The eight Phase 00.1 cases cover child environment precedence, successful cleanup, startup and migration failures, interruption during startup and preflight, mismatched resource ownership, and repeated cleanup with directory identity checks. These tests run without Docker or the Windows spooler.

## Phase 00.1 verification on December 6, 2026

| Check | Actual result |
|---|---|
| Backend `npm test` | Exit `0`. 34 passed, 0 failed, 0 skipped. The synthetic two-page PDF was submitted to the fake printer. |
| Normal live run | Exit `0` on Docker Engine `29.10.1` and Compose `v5.8.1`. The runner recorded migrations `001`–`005` and received authenticated Redis `PONG`, with deliberately conflicting PostgreSQL and application connection settings in its parent environment. |
| Windows Ctrl+C during Compose startup | Exit `130`. The runner skipped service verification and removed its resources. |
| Windows Ctrl+C during live PostgreSQL preflight | Exit `130`. The runner skipped migration and Redis stages and removed its resources. |
| Resource inspection | From the repository directory, each verified run had zero leftover containers, networks, volumes, or temporary directories. A separate sentinel container, network, volume, and file survived every runner teardown. The verification harness removed its sentinels afterward. |
| Recovery of a simulated abandoned project | An existing recovery lock rejected a second recovery attempt without touching the fixture. Recovery then exited `0`, removing only the disposable fixture container, network, and temporary directory. Zero project resources remained. |
| Remaining limits | POSIX `SIGTERM` cleanup was exercised through the regression harness. Native POSIX signal delivery and cleanup after uncatchable termination were not verified. |

Initial verification exposed a missing Windows Compose plugin-discovery path in the environment allowlist. The final build includes those paths. The first multi-console test also inherited the observer's Ctrl+C suppression into a later console. The successful repeat cleared it between runs.

## Rollback

To roll back Phase 00.1, restore the pre-Phase 00.1 versions of `run.js`, `fixtures.js`, `compose.yml`, and this baseline document, then remove only the added `check-services.js` and `run.test.js`. Keep the audit issue tracker and original fixture tests. If a test project still exists, use the recovery command before reverting the runner.
