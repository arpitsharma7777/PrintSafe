# Audit execution plan

Work from the issue tracker and the current checkpoint. Check rollback before implementation. Run focused regressions as changes land and full affected-component checks at acceptance. Keep open items visible and continue independent authorized changes. Commit accepted, separable changes locally. Set RESOLVED only with evidence for the original finding and a scoped commit.

| Batch | Scope | Shared acceptance gate |
| --- | --- | --- |
| 1. Dependencies | PS-08 and PS-09, including the credential-log gate, backend development watcher and frontend PDF.js compatibility | Backend parallel tests and syntax, full and production audits, targeted startup or watcher checks, frontend lint, TypeScript, build and stock preview when affected |
| 2. Security and privacy | PS-02 through PS-07, PS-11, PS-22 | Defensive focused regressions, backend suite, affected frontend checks, disposable auth and lifecycle as relevant |
| 3. Print and data reliability | PS-13, PS-14, PS-16, PS-18, PS-19 | Backend suite, fresh and upgrade migrations when affected, two consecutive disposable lifecycle passes with a fake printer |
| 4. UI and performance | PS-20, PS-21, PS-23, PS-24 | Affected backend and frontend checks, customer and operator browser workflows, measured performance comparison |
| 5. Release readiness | PS-25 through PS-27 | Final backend, frontend, dependency and disposable integration gates, including two consecutive lifecycle passes |

Reuse evidence for unchanged inputs. Keep platform-specific and operational limits in the verification record. Review the status of every issue before any production-readiness conclusion.
