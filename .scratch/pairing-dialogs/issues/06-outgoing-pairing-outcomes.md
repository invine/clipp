# 06: Follow the outgoing pairing request for one peer

**What to build:** After submitting a Pairing Target, the initiator sees a truthful status for that device. Closing the task or receiving a response for another target cannot mix the two requests.

**Blocked by:** 01 — Use another device’s Pairing Target from Pair.

**Status:** resolved

**Visual targets:** [Waiting](../references/waiting.png), [storage retry](../references/finishing.png), [paired](../references/paired.png), [declined](../references/declined.png). Keep the original incoming [Trust requests row](../references/compact-incoming.png). Use the [outgoing-state guide](../visual-reference.md#4-outgoing-outcomes-and-incoming-boundary).

- [x] Associate each submitted target with its validated Peer ID across text, scan and import. Carry this through the runtime seam if the immediate success result is insufficient. Use known names/aliases and a Peer ID fallback. Preserve other callers of the existing submission API.
- [x] **Waiting for approval** explains where to approve. Closing it leaves the signed request active. Reopening within the owning session picks up actual current state for the same target.
- [x] Show **Finishing pairing** on accepted response with local storage retry. Show **Device paired** only with current active local membership. A lost/unobserved response, an explicit rejection and an uncertain submission have distinct copy and recovery. **Back to pairing** supports a fresh attempt. Do not manufacture connectivity or sync status.
- [x] Two same-named targets, out-of-order outcomes, disappearance of a wait and Identity Rotation cannot attach another peer’s state to the task. Incoming requests while QR is open still use the original Devices route and controls.
- [x] Exercise the mounted workspace with deferred results and authoritative observations, and an initiating/approving host journey proving local approval and remote membership are distinct. Compare a compact and wide outcome view with the references. Existing transport/serialization contracts and notification routes remain intact.

## Answer

Integrated in `259005a2efe829889cd82bca8e87fe7ad7822fa3`, `89a2b2c9d7340619187941401aa06ebbb82256b4`, and `603dbaaa902dca361f95d894a5af1c274f7ab582`. Pair tracks the submitted Peer ID through approval, storage retry, decline, expiry and confirmed membership. The request’s status remains accessible alongside a newer draft. The exact packaged two-profile journey verified actual signed QR submission and recipient approval before confirmed membership on the initiator. Both final review axes passed. See `.local/pairing-dialogs/evidence/06/` and `.local/pairing-dialogs/evidence/final-603/`.
