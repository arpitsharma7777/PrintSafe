# PrintSafe audit work

- Use `docs/audit-issue-tracker.md` for issue status and `docs/audit-progress.md` for the next action. Batch scope and verification are in `docs/audit-execution-plan.md` and `docs/audit-verification.md`.
- Preserve accepted work and take scoped rollback checkpoints. Run focused checks during implementation and shared gates at batch acceptance. Record failures, exit codes, and limits.
- Use disposable PostgreSQL and Redis, synthetic documents and accounts, and the fake printer. Keep real environments, customer resources, existing snapshots, development PostgreSQL and its volume, and `printsafe-test-CbOeMa` intact. Clean up only verified owned resources.
- Make scoped local commits for accepted work. Require separate authorization for destructive operations, changes to persistent environments, major or breaking changes, and physical printing. Keep production deployments, pushes, and merges outside this workflow.
