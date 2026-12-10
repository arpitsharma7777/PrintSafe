# Controlled beta environment

Use the [Blueprint](../render.yaml) and [staging runbook](render-deployment-plan.md). No local environment file is a deployment artifact.

| Setting | Required value or source |
| --- | --- |
| NODE_ENV, NODE_VERSION | `production`, `22.23.5` as rehearsed. Review the runtime security patch before promotion. |
| PORT | Render-provided integer 1–65535. Production listens on 0.0.0.0. |
| FRONTEND_URL, PUBLIC_BACKEND_URL | Manually set both to the identical canonical public HTTPS origin, without credentials, path or trailing slash. |
| DATABASE_URL, REDIS_URL | Private connectionString references to the expected managed instances. Enable internal Key Value authentication. Verify TLS where required. No ambient PG overrides. |
| JWT_SECRET | Dashboard secret. Generate 32 random bytes in a trusted password manager or secret generator and encode as 64 hexadecimal characters. Keep stable across releases. Key rotation revokes operator sessions and cancellation grants. |
| JWT_EXPIRES_IN | Default 12h. Valid 1 second to 7 days, numeric input means seconds. |
| PRIVATE_STORAGE_MOUNT | `/var/data`, dedicated writable Linux persistent disk. Runtime creates private documents, staging and purge-lock directories. |
| PRINT_EXECUTION_MODE | `disabled` in the cloud. Existing Windows development execution uses `windows-local`. This production startup profile requires a Linux mount. A production Windows host would need separately validated storage support. |
| SHOP_REGISTRATION_MODE, SHOP_INVITATION_TTL_HOURS | `invite` or `disabled`, default invite TTL 24 hours (1–168). Omit legacy SHOP_REGISTRATION_ENABLED. |
| SHOP_PRINTER_ALLOWLIST | Omit or use an empty object. Printing-disabled mode also prevents dispatch. |
| LOG_LEVEL | `info`. Restrict access to logs, which can include resource identifiers. |
| SESSION_TTL_MINUTES | Default 15. Production accepts 1–60 minutes. |
| SESSION_RATE_LIMIT_WINDOW_MS, JOB_RATE_LIMIT_WINDOW_MS | Default 900000 each. Production accepts positive integers through 86400000. |
| SESSION_RATE_LIMIT_MAX, JOB_RATE_LIMIT_MAX | Default 20 sessions and 10 upload attempts per window, shared across the production instance. Maximum setting 1000. |
| SEED_DEMO_OPERATOR, OPERATOR_EMAIL, OPERATOR_PASSWORD | Omit. Demo seeding stays prohibited in production. |
| PRINTSAFE_APPROVE_LEGACY_SHOP_BACKFILL | Unset. Any legacy database adoption requires separate verified ownership and approval. |
| VITE_API_URL, VITE_WS_URL, VITE_DEFAULT_SHOP_SLUG, VITE_API_PROXY | Omit all for this build. Browser API and Socket.IO use the same origin. Vite variables are public. |

Confirm effective configuration through safe presence and health checks. Never print connection strings, invitation codes, tokens or private environment files. The pre-deploy migration runs against the private database before the web process starts and requires no document mount. Runtime health requires the private mount, exact migration ledger, expected schema and reachable Redis. [Render environment variables](https://render.com/docs/configure-environment-variables)
