# 02: Show and copy this device’s Pairing Target

**What to build:** The existing QR icon opens the local device’s QR, identity and copy action directly. The device continues displaying its code when a Trust Request arrives.

**Blocked by:** None (can start immediately).

**Status:** resolved

**Visual targets:** [Wide QR](../references/qr.png), [compact QR](../references/phone-qr.png), [oversized target](../references/text-only-qr.png), [original incoming request row](../references/compact-incoming.png). Use the [geometry and QR copy guidance](../visual-reference.md). Reuse existing task-shell primitives; this ticket can land first.

- [x] One activation opens **Your pairing code**. In order, show instructions, a centered square QR, the local identity block with accessible full Peer ID disclosure, and **Copy pairing text**. Close returns directly to the QR toolbar button on Devices.
- [x] Use the actual generator, signed target, full quiet zone and copy encoding. Verify a generated image round-trips to the intended target. Confirm readability when scaled to the reference size, including a dense target. A copy-only target displays **Share pairing text**, explanation, identity and copy with no empty image space.
- [x] Preserve pending generation, generation retry and scoped copy acknowledgement. Prevent duplicate writes while pending. Surface confirmed, rejected and unconfirmed writes accurately, with manual text selection on refusal. A late result from an old identity or closed task cannot alter the current screen.
- [x] Inject an incoming request while QR is open. QR stays open, then Close reveals the production Devices row with full Peer ID, sent time, **Reject** and **Approve**. Existing notification navigation, decision behavior and feedback policy continue to pass their regression tests.
- [x] Use the mounted code task and the real runtime generation/copy seam. Compare wide and compact screenshots, check long Peer ID expansion, short hosts, focus return and dark-mode quiet zone.

## Answer

Integrated as `df2b02c6f7abc3676fd7ceac6a9188ea909140f3`. Show my QR opens the local code, identity and copy action directly. Scoped Standards and Spec review found no blockers. Nine integrated mounted pairing tests and thirteen incoming Trust Request regressions passed. The dense QR decoded at its displayed size. Visual evidence and verification are in `.local/pairing-dialogs/evidence/02/`.
