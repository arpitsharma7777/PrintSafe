# Audit progress

- Branch `feature/beta-hardening-p0`. Last accepted implementation commit `101a2cf38ed97d24e569a54c7415b2958d8232ba`.
- The issue tracker records 13 RESOLVED issues, PS-08 and PS-09 as PARTIAL, and 12 OPEN issues.
- Batch 1 verified both locked candidates. The remaining upstream advisory is tracked in PS-08 and PS-09. Phase 04A.1 diagnostics retain the eight-second deadline. No redaction defect was observed, and the cause of historical timeouts is unconfirmed.
- Batch 1 paths are `AGENTS.md`, the three execution records, the audit tracker, both backend dependency files, `backend/tests/authLogging.test.js`, and the frontend lockfile. The scoped Batch 1 commit is identified by `fix(deps): stabilize PrintSafe audit dependencies` on this branch.
- Batch 2 security and privacy is accepted. The PS-02, PS-03, PS-05, PS-06, PS-07, PS-11 and PS-22 changes are in `998753a60f8d7b931eac1660580631b51e998e9d`.
- The owner approved the PS-06 cancellation grant. Roll out the coordinated frontend and backend for that contract. Old open sessions rely on shop operators for cancellation.
- PS-04 is accepted under `fix(auth): persist operator session revocation` on this branch. The operator session rollout requires migration 007. Keep revocations effective during rollback by rotating the JWT key before serving traffic with the older backend.
- Next batch is print and data reliability. Start with the shared PS-13 and PS-14 state transitions in `backend/src/modules/jobs/jobs.service.js`, `jobs.repository.js` and `backend/src/modules/printer/printer.service.js`. The current printer lock can expire while the original owner is still running and can be released by printer name alone. Preserve the accepted protected PRINTING claim and purge behavior while designing owner-checked locking and durable submission evidence. Then cover PS-16, PS-18 and PS-19.
