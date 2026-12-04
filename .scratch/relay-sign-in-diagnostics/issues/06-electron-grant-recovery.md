# 06: Electron Login Grant recovery

**What to build:** Resume the original grant after an interrupted exchange or failed credential write and a desktop restart.

**Blocked by:** 05

**Status:** resolved

- [x] Enroll a new or usable existing grant, durably prepare recovery before the exchange, and negotiate legacy behavior with older relays.
- [x] Through normal Electron auth and protected storage, drop the committed response, restart and complete an authenticated operation on the original grant with no browser login. Repeat with an interrupted successor write and temporary storage failure.
- [x] Cover concurrency, interrupted recovery, revocation, explicit removal and permanent loss. Expose safe credential-read, exchange and durable-write outcomes.

## Comments

2026-12-03 — Coordinator claimed for implementer `desktop_recovery`. Relay ticket 05 is resolved.

2026-12-03 — Source and integration `dbf3a1bcebfc5a437edb1780ab3bca2da858f46f`. Independent integrated focus 113/113. Three fresh Electron/TLS PostgreSQL scenarios authenticated on the original persisted grant after refresh response loss, a successor SQLite write failure, and consecutive refresh/recovery response losses. Used a synthetic predecessor and isolated Electron mock keychain. See local `evidence/ticket-06/merger-review.md`. The simultaneous separate Electron processes sharing one profile need a single-owner guard and a process-boundary regression before final closure.

2026-12-03 — Resolved after profile ownership remediation integrated at `0a6f6ff488f809edd3b95384e7c25523009a6de7`. The built process regression verifies duplicate launch exits before owning the same profile, the primary restores, independent profiles can still run, and Quit permits reopening. Targeted and real export/Quit checks passed. See local `evidence/ticket-06/profile-ownership-merger.md` and the previous same-grant evidence.
