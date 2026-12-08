# 02: Add an explicit Peer ID relay and recover an interrupted save

**What to build:** Set up an explicit relay with its Peer ID and complete multiaddrs. For either relay type, recover from partial or uncertain saves and continue against the correct relay. Start from the existing draft and mutation behavior.

**Blocked by:** [01 — Add an authenticated-discovery relay](01-authenticated-discovery.md)

**Status:** resolved

- [x] Select Unauthenticated Peer ID. Keep the optional name, clear the previous endpoint and show Peer ID followed by Complete multiaddrs, one per line. Match the [wide](../references/explicit-desktop.png) and [compact](../references/explicit-phone.png) references, including the hint, textarea height and action order.
- [x] Enter two complete addresses for the same peer. Enter in the address field adds a line. Saving issues one explicit add with both addresses. The confirmed result appears in the inventory. A rejected address leaves the raw input available for correction.
- [x] Dismiss and reopen a populated explicit draft, including across a resize or interruption. Restore type, Peer ID and multiline input. Discard explicitly and confirm the next Add starts blank in discovery mode.
- [x] Drive a partial result that persisted the configuration through the workspace adapter. Show the reported outcome, retain later edits, and use the assigned key for the next mutation. Verify one relay in the inventory and no second add.
- [x] Drive an unconfirmed result. Keep the draft and prevent a blind resubmit. Where refresh is available, cover refresh failure and success. A refresh finding the saved key resumes that relay. A refresh finding no saved relay lets the user review and retry. A late response from a dismissed task must not overwrite a different active draft.
- [x] Verify recovery and duplicate prevention by observing the dialog, resulting inventory and adapter effects. Compare wrapping and action reachability with the [rejected-save reference](../references/discovery-rejected.png), using the actual outcome’s copy. [Spec](../spec.md) · [Visual comparison guide](../visual-reference.md)

## Answer

Integrated in `594d016123c0d246a15ab2112ed348a884b82ab9`, with review fixes in `46c68110fdb148a1c3506145078e0ffeb5dea7a2` and `df5f03a960d8cd888d52dd748b2d7ae195cdc72d`. The mounted workspace verified a two-address Add, correction after a rejected address, both refresh outcomes and one saved inventory row. Late results preserve newer drafts even when the relay is already listed under the assigned key. Notification Back restores the retained Add when its edits were merged into the saved relay’s editor.

The 43 final mounted relay regressions, 47 relay session tests and captures are recorded in `.local/add-relay-dialog/evidence/02/`. The explicit textarea uses the written 80 px minimum, placing the actions lower than in the frozen 60 px textarea capture. Both actions remain reachable in the short-host comparison.
