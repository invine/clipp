# 03: Let Android sleep between transfers

**What to build:** Keep Background Continuity available without holding the CPU awake for the lifetime of the service. Demonstrate that a sleeping phone can recover eligible Clips without reopening Clipp.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Observe zero idle lock time attributable to Clipp after work settles, including while waiting for peers or paused. Remove obsolete permission expectations if no wake lock remains necessary.
- [x] Justify any temporary lock with a concrete transfer need. Verify finite timeout, overlapping work, failure, cancellation, Stop and destruction leave no leaked lock. Do not replace the lock with periodic wakes.
- [x] Exercise the service-owned worker through lock, sleep and wake. Verify automatic recovery once execution and networking resume, storing an eligible missed Clip exactly once without applying history to the clipboard.
- [x] Preserve opt-in, notification controls and foreground-only capture. Update the previous release guidance and regression checks to match the new power behavior.

## Comments

The wake-lock removal source `fb6b9c7e796f6fa79074b9581bcb0573518212d5` is integrated at `660c9641bcbaf25853e77df0a93130e2400b2838`. Android unit tests and instrumentation compilation passed. The isolated API 31 acceptance run passed the application-readiness probe and all 28 native matrix cases, including the permission and waiting, paused, and stopped wake-lock checks. The owning Android and history integration suites passed 114 tests.

Physical CPU suspend, locked delivery timing, and incremental drain remain part of ticket 07.
