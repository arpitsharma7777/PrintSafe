# Audit verification

## Accepted starting evidence

- PS-15 closeout at `9df34de637442648d40b12b9b18ff2059413c8c6` passed 75 backend tests and 73 JavaScript syntax checks.
- The Phase 04A candidate previously returned zero production advisories and six affected package entries across nine advisory IDs in the full audit. Production startup passed. Two consecutive standard lifecycle runs passed 28/28 groups each. The normal parallel suite timed out in the credential fixture and reported 74/75.
- Phase 04A.1 independently reproduced the eight-second timeout on both locked dependency trees. The observed baseline timeout captured zero output bytes. The observed candidate success logged its first response after about 6.328 seconds and completed after about 6.483 seconds. Its redaction assertions passed. The observed candidate suite failed a separate fixture readiness check.
- Phase 04A.1 verified 75 SHA-256 checks across twelve rollback snapshots, removed its owned comparison workspace, and found zero owned containers, networks, volumes, temporary directories, browser processes, or fixture processes. Development PostgreSQL, its persistent volume, and the legacy temporary directory were preserved.

## Batch 1

| Check | Result |
| --- | --- |
| Backend locked install and regressions | `npm ci --engine-strict` exited 0 with 205 packages. Normal parallel suite passed 76/76, exit 0, 12.399 seconds wall time. Backend JavaScript syntax passed 73/73, exit 0. |
| Credential-log subprocess | The initial focused run passed 2/2, exit 0. The locked parallel suite passed both tests with the original eight-second deadline. The harness distinguishes launch, fixture phases, process exit, and output close. It retains credential absence, header redaction, and benign metadata assertions. Synthetic launch failure, output drain, deadline, and unrelated process survival passed. The historical cause remains unconfirmed. |
| Backend dependency audit and watcher | The full audit moved from six affected entries to three high entries, exit 1. Production audit returned zero, exit 0. The approved production lock entries are byte-equivalent as parsed records before and after removing Nodemon. Node 22.15.0 watch mode loaded a synthetic entrypoint and restarted after an imported module change, exit 0. The previous production startup and consecutive 28/28 disposable lifecycle results remain applicable to the unchanged Phase 04A production tree. |
| Frontend dependency audit | Compatible lockfile resolution reduced the full audit from 27 to three high entries, exit 1. Production audit reported the same three entries, exit 1. Both remaining trees trace to one upstream advisory in Node `ws` (GHSA-37g9-w4hg-h9qr). The upstream Engine.IO client uses `~8.21.0`, below the advisory's fixed release. No forced downgrade or override was applied and no new advisory ID was reported. |
| Frontend build and preview | Clean install added 258 packages, exit 0. ESLint, both TypeScript configs, and the build all exited 0. React-PDF 11.0.0 and the local PDF.js worker still use one version, 6.3.289. The first browser harness timed out before preview. The browser check passed after enabling CDP Page events and initialization, using the same stock build. It rendered synthetic red and green pages at 360×540 and 360×225 via the bundled worker, exit 0. Socket.IO polling and WebSocket connections and event acknowledgement passed with the installed client and backend server on loopback, exit 0. Vite reports bundle size, overlapping import, and future config loader warnings. |

Rollback snapshot `printsafe-batch1-before-IJwenb` contains six SHA-256-verified original files, including the pre-existing Phase 04A manifest and lockfile. Restore only the affected paths from that snapshot if reversing Batch 1 while retaining the original Phase 04A candidate. Earlier snapshots remain available. Live release and physical printing require their own verification.

Post-run inspection found zero owned disposable containers, networks, volumes, temporary directories, browser processes, and fixture processes. The development PostgreSQL container and volume metadata matched the recorded baseline. The legacy directory was preserved.
