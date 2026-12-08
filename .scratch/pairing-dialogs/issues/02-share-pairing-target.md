# 02: Show and copy this device’s Pairing Target

**What to build:** The existing QR icon opens the local device’s QR, identity and copy action directly. The device continues displaying its code when a Trust Request arrives.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

**Visual targets:** [Wide QR](../references/qr.png), [compact QR](../references/phone-qr.png), [oversized target](../references/text-only-qr.png), [original incoming request row](../references/compact-incoming.png). Use the [geometry and QR copy guidance](../visual-reference.md). Reuse existing task-shell primitives; this ticket can land first.

- [ ] One activation opens **Your pairing code**. In order, show instructions, a centered square QR, the local identity block with accessible full Peer ID disclosure, and **Copy pairing text**. Close returns directly to the QR toolbar button on Devices.
- [ ] Use the actual generator, signed target, full quiet zone and copy encoding. Verify a generated image round-trips to the intended target. Confirm readability when scaled to the reference size, including a dense target. A copy-only target displays **Share pairing text**, explanation, identity and copy with no empty image space.
- [ ] Preserve pending generation, generation retry and scoped copy acknowledgement. Prevent duplicate writes while pending. Surface confirmed, rejected and unconfirmed writes accurately, with manual text selection on refusal. A late result from an old identity or closed task cannot alter the current screen.
- [ ] Inject an incoming request while QR is open. QR stays open, then Close reveals the production Devices row with full Peer ID, sent time, **Reject** and **Approve**. Existing notification navigation, decision behavior and feedback policy continue to pass their regression tests.
- [ ] Use the mounted code task and the real runtime generation/copy seam. Compare wide and compact screenshots, check long Peer ID expansion, short hosts, focus return and dark-mode quiet zone.
