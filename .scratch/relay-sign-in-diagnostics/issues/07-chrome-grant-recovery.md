# 07: Chrome Login Grant recovery

**What to build:** Recover the original grant when the extension service worker terminates during enrollment, renewal or successor storage.

**Blocked by:** 05

**Status:** resolved

- [x] Record recovery state in the credential-owning extension context, survive service worker recreation, and keep credential material out of extension UI and diagnostic state.
- [x] Authenticate on the same grant after a committed refresh response is lost and after a failed successor write. Exercise existing-grant enrollment and older relay behavior.
- [x] Cover competing worker/offscreen activity, removal during recovery, temporary storage failure, revocation and permanent loss. Emit safe outcomes for incident capture.

## Comments

2026-12-03 — Coordinator claimed for implementer `chrome_recovery` after 05 resolved and the shared protocol landed in client integration.

2026-12-03 — Resolved. Source `d71c6ab347a59301253fd4e979137b679b2fbaee` integrated at `7af90039cab2b93ca8f3a6a4849de52ef81a4c9c`. The production Chrome build, 39 focused tests and four real Chromium/TLS/PostgreSQL scenarios passed. The fresh worker completed authenticated Relay Discovery on the original persisted grant after reply loss, successor write failure, repeated reply loss, and with a legacy relay fixture. See local `evidence/ticket-07/merger-review.md`.
