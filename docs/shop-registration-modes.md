# Shop registration modes

The public registration change builds on the invite-only implementation at `68a9b7a`. Both paths share the existing request validation, bcrypt password hashing, normalized-email index, and shop/operator transaction. Invite mode checks eligibility and redeems the invitation inside that transaction. Public mode leaves invitation records alone. No migration follows 010.

The backend returns the effective mode through `GET /api/auth/register` and retains the previous `HEAD` availability response. The legacy flag selects invite mode only when the mode variable is absent. Invalid mode values close registration. Public signup requires explicit development or test mode and a direct loopback socket. Keep the pilot off tunnels and reverse proxies. Shared Redis counters limit public attempts before hashing and block enrollment during a Redis outage. [Configuration and rollback](../README.md#local-public-registration)

## Verification

The scoped rollback snapshot `printsafe-public-registration-before-fjy7lT` contains ten original file hashes. The prior local activation notes and persistent database are outside this change.

- Focused registration and tenant tests passed 3/3, exit 0. They exercised the legacy precedence rules, closed modes, field allowlists, invite throttling, and the Redis-outage response before hashing.
- Disposable `node tests/integration/run.js --registration` exited 0. It applied migrations 001–010, rehearsed the existing 009-to-010 upgrade, authenticated Redis, and verified invite behavior, public duplicate and rollback behavior, the shared and per-IP counters, password hashing, operator sign-in, tenant isolation, and printer authorization. Public signup left invitation metadata unchanged.
- Chrome against the stock production build and disposable services exited 0. It verified the disabled view, invitation field in invite mode, public signup without the invitation field, sign-in, setup and profile persistence, dashboard, QR generation, an anonymous synthetic PDF upload, and rendered PDF preview. The fixture used a fake printer and submitted no print jobs.
- With `NODE_ENV=test`, `node scripts/verify.js --integration` passed in 155.5 seconds, exit 0. It verified ten Markdown files, 97 JavaScript syntax checks, 101 backend tests, frontend lint, TypeScript and build, and two consecutive disposable lifecycle passes at 31/31 groups each.
- Cleanup found zero owned Docker containers, networks, volumes, or temporary directories. The development PostgreSQL container and volume retained their identities. The existing local activation notes were kept outside the commit, and public mode remains inactive in the running development backend.
