# Audit progress

- Branch `feature/beta-hardening-p0`. Last accepted implementation commit `101a2cf38ed97d24e569a54c7415b2958d8232ba`.
- The issue tracker records 18 RESOLVED issues, PS-08 and PS-09 as PARTIAL, and seven OPEN issues.
- Batch 1 verified both locked candidates. The remaining upstream advisory is tracked in PS-08 and PS-09. Phase 04A.1 diagnostics retain the eight-second deadline. No redaction defect was observed, and the cause of historical timeouts is unconfirmed.
- Batch 1 paths are `AGENTS.md`, the three execution records, the audit tracker, both backend dependency files, `backend/tests/authLogging.test.js`, and the frontend lockfile. The scoped Batch 1 commit is identified by `fix(deps): stabilize PrintSafe audit dependencies` on this branch.
- Batch 2 security and privacy is accepted. The PS-02, PS-03, PS-05, PS-06, PS-07, PS-11 and PS-22 changes are in `998753a60f8d7b931eac1660580631b51e998e9d`.
- The owner approved the PS-06 cancellation grant. Roll out the coordinated frontend and backend for that contract. Old open sessions rely on shop operators for cancellation.
- PS-04 is accepted under `fix(auth): persist operator session revocation` on this branch. The operator session rollout requires migration 007. Keep revocations effective during rollback by rotating the JWT key before serving traffic with the older backend.
- Batch 3 is accepted in `fix(print): record durable attempts and isolate printer ownership`. Rollout requires migration 008 and explicit per-shop printer assignments. Historical jobs with uncertain submissions remain protected for review. Accepted snapshot locations and verification outcomes are in the verification record.
- Next batch is UI and performance. Start PS-20 with bounded, ordered expiry discovery, queue/history query indexes and shop-scoped socket cache invalidation. Inspect PS-21 status freshness and cancellation feedback, PS-23 keyboard access and actual upload progress, and PS-24 route and PDF bundle splitting. Preserve the Browser PDF.js and accepted-submission checks when rebuilding.
