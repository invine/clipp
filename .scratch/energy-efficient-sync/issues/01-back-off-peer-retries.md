# 01: Back off failed connections to Active Members

**What to build:** Keep sharing with reachable devices while an offline device or a failed direct upgrade consumes progressively less work. Apply the shared behavior to Android, Electron and Chrome.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Start promptly and exhaust eligible alternate routes before counting a failed pass. Use the [retry schedule](../spec.md#shared-retry-policy) independently per Active Member. Show fewer dials and exact lookups over a simulated offline hour than the current 30-second cadence.
- [x] Keep a working Relayed Connection during direct probe failures. Verify later upgrade, immediate recovery after actual reachability loss and uninterrupted live sharing with another member.
- [x] Exercise explicit sharing and newly available routes during backoff and during an outstanding dial. Coalesce duplicate triggers, honor Auto Sync and do not replay Share Now.
- [x] Prove via public connection behavior that stop, removal, revocation and Device Identity replacement leave no stale dials. Demonstrate that the three runtime owners use this policy.

## Comments

Integrated as `dba7d4c65409b4cfaa035981249cc5d39877a027`. The shared scheduler is used by Android, Electron, and Chrome. The matched source fixture observed 120 exact lookups and 120 dials in the baseline hour and 9 of each in the candidate hour, with zero dials to the healthy direct member in both.

The integration reviewer checked ticket scope and ran 79 focused tests across peer scheduling, transport, and runtime owners on Node 24.16.0. Lint and the source focused tests also passed. Full verification and operating-system measurements are tracked under ticket 07.
