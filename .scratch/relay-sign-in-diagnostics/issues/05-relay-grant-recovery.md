# 05: Recover a committed refresh through the relay

**What to build:** Allow a supporting client with valid Login Grant Recovery Proof to finish an interrupted rotation of the same grant through the public relay authentication interface.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Document and exercise a versioned wire and persistence contract, capability negotiation, proof and exchange scope, enrollment and bounded retention of pending state.
- [x] Run controlled requests through actual authorization and persistent grant state. Cover before-send interruption, commit with a lost response, uncertain acknowledgement, failed first enrollment response, repeated recovery and concurrent requests.
- [x] Current authorization, grant expiry, revocation and account status govern each recovery. Reject mismatched proofs and preserve strict legacy replay handling. Verify mixed-version service behavior.
- [x] Support upgrade of an existing usable grant at its ordinary refresh. Exercise migration and cleanup after completion, replacement and revocation.

## Comments

2026-12-03 — Coordinator claimed for implementer `relay_recovery`.

2026-12-03 — Relay implementation fast-forwarded to `9ead2f39ee6b15c78cde56aa68a2004b6e5091ed`. Canonical routine and race passed. Integrated TLS PostgreSQL tests passed for eight public native OAuth scenarios, including recoveries on the same persisted GrantID. Retained private evidence: `evidence/ticket-05/` in the local effort directory. Standards review flagged three active operator instructions that still name schema 16. Resolution awaits their correction and review.

2026-12-03 — Resolved after the independently reviewed operator guidance correction was integrated at relay `e913a0bb82339356206238c2c8af2be1c1154418`. Runtime and verification inputs are unchanged from the verified relay implementation. The local `evidence/ticket-05/schema-17-docs.md` records review and applicability. Client adapter adoption and runtime qualification continue in 06–08 and 10.
