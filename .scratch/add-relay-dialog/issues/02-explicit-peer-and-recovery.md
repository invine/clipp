# 02: Add an explicit Peer ID relay and recover an interrupted save

**What to build:** Set up an explicit relay with its Peer ID and complete multiaddrs. For either relay type, recover from partial or uncertain saves and continue against the correct relay. Start from the existing draft and mutation behavior.

**Blocked by:** 01 — Add an authenticated-discovery relay

**Status:** ready-for-agent

- [ ] Select Unauthenticated Peer ID. Keep the optional name, clear the previous endpoint and show Peer ID followed by Complete multiaddrs, one per line. Match the [wide](../references/explicit-desktop.png) and [compact](../references/explicit-phone.png) references, including the hint, textarea height and action order.
- [ ] Enter two complete addresses for the same peer. Enter in the address field adds a line. Saving issues one explicit add with both addresses. The confirmed result appears in the inventory. A rejected address leaves the raw input available for correction.
- [ ] Dismiss and reopen a populated explicit draft, including across a resize or interruption. Restore type, Peer ID and multiline input. Discard explicitly and confirm the next Add starts blank in discovery mode.
- [ ] Drive a partial result that persisted the configuration through the workspace adapter. Show the reported outcome, retain later edits, and use the assigned key for the next mutation. Verify one relay in the inventory and no second add.
- [ ] Drive an unconfirmed result. Keep the draft and prevent a blind resubmit. Where refresh is available, cover refresh failure and success. A refresh finding the saved key resumes that relay. A refresh finding no saved relay lets the user review and retry. A late response from a dismissed task must not overwrite a different active draft.
- [ ] Verify recovery and duplicate prevention by observing the dialog, resulting inventory and adapter effects. Compare wrapping and action reachability with the [rejected-save reference](../references/discovery-rejected.png), using the actual outcome’s copy. [Spec](../spec.md) · [Visual comparison guide](../visual-reference.md)
