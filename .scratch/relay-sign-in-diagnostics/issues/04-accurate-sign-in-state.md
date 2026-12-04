# 04: Correct premature sign-in

**What to build:** Keep a signed-in client in a recoverable state while it loads configuration, waits for local storage, or retries a transient connection problem.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Electron, Chrome and Android distinguish loading, pre-send transport failure, temporarily unavailable storage, ambiguous post-send outcome and authoritative refusal.
- [x] Verify sleep, late renewal, offline/resume, duplicate refresh and removal during pending work through the controller and visible UI. Prevent stale work restoring removed configuration.
- [x] A retryable failure never briefly displays a sign-in action. Permanent loss is surfaced accurately, with a bounded local reason for later incident capture.

## Comments

2026-12-03 — Coordinator claimed for implementer `accurate_state`.

2026-12-03 — Source `c936cd38b04e6ec9ea81a4fbb2811bb714eff568` integrated at `7aa814d4945a200697f74857e3ee1c2f5305b5d8`. All integrated runtime typechecks and 152 focused tests across 10 suites passed. Review reproduced permanently unreadable Electron protected storage being treated as temporarily unavailable on repeated fresh owners. The overlapping Electron repair is assigned within 06. This ticket remains claimed until that distinction is reviewed and verified. Local evidence: `artifacts/ticket-04-merger-evidence.md`.

2026-12-03 — Resolved after the distinct Electron unreadable-credential fix integrated at `dbf3a1bcebfc5a437edb1780ab3bca2da858f46f`. A usable protection backend plus repeated decryption failure now surfaces permanent local loss; temporary backend failure preserves the credential. Independent integrated tests passed. See local `evidence/ticket-06/merger-review.md` and the earlier cross-runtime evidence.
