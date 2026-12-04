# 09: Preserve sign-in incidents in the common report

**What to build:** Include the first sign-in prompt, its lead-up and its eventual outcome in the ordinary Settings export on each client.

**Blocked by:** 01, 02, 03, 04

**Status:** resolved

- [x] Join trigger and timing, credential read and write, exchange outcome, controller decision and visible prompt with opaque local references. Distinguish a remote refusal from a local or unknown outcome.
- [x] Protect the latest three incidents per configured relay for up to 30 days in a separately bounded record. Exercise rotation of general logs, another sign-in, restart, multiple relays and a later recovery.
- [x] Verify the exported incident is understandable at the default level, survives general log churn, and contains no sensitive content or persistent external identifiers.

## Comments

2026-12-03 — Coordinator claimed for implementer `incident_history` after all declared Settings/state predecessors resolved.

2026-12-03 — Initial source `09c73c07ce987647d6f3b1b075d0a28e65f73612` integrated at `9d223766df03c68c2855b6dbb14cffdcfe4733a8`. Integrated 168 focused tests and the built Chrome incident export passed. The exact source probes generated retained incident reports on all three clients. Review showed Android's 2 MiB aggregate ceiling rejected 450 well-formed incidents for 150 configured relays. The same claim is retained for a per-relay budget remediation. Local evidence: `evidence/ticket-09-merger-review.md`.

2026-12-03 — Resolved after per-relay Android budget remediation `ce11d7713bbb711e4f060e6b48c9f6f56ff619d9`. Integrated 169 focused tests passed. Native version-1 compatibility, refused replacement and single read-only file handoff passed. The actual offline Settings report contained 1,920 incidents for 640 relays and excluded the synthetic endpoint marker. The bounded-collection notice was visible in this scale run. See local `evidence/ticket-09-budget-merger-review.md`.
