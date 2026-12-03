# 08: Android Login Grant recovery

**What to build:** Keep the original grant usable across Android process recreation, delayed resume and temporary secure-storage failure.

**Blocked by:** 05

**Status:** resolved

- [x] Prepare protected recovery state before refresh. Exercise enrollment, an interrupted successor write, and a committed response lost before process death.
- [x] Through the Android credential path, reconnect and authenticate on the same grant after recreation. Cover a temporarily unavailable secure store and deny recovery when the grant becomes invalid.
- [x] Exercise older relays, configuration removal, concurrency and permanent loss. Emit safe outcomes for incident capture.

## Comments

2026-12-03 — Coordinator claimed for implementer `android_recovery` after 05 resolved and shared recovery code integrated.

2026-12-03 — Resolved at source and FF integration `354f7e6569c2622df373e934f148bfae82962cc1`. The Android build and 36 focused integrated checks passed. Exact APKs and native receipts confirm new process PIDs and authenticated Discovery on the original persisted GrantID through committed reply loss and consecutive reply losses. Keystore, successor-write, refusal and compatibility outcomes are in local `evidence/ticket-08/verification.md` and `evidence/ticket-08/merger-review.md`.
