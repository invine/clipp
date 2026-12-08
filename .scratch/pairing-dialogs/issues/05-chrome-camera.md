# 05: Scan a Pairing Target in the Chrome extension

**What to build:** A Chrome user can start a live scan from Pair while retaining image import, clipboard read and manual paste. The capture belongs to a visible extension surface and sends the result through the existing extension pairing action.

**Blocked by:** 03 — Offer live scanning by capability on Android.

**Status:** resolved

**Visual targets:** [Chrome with camera](../references/chrome-camera.png), [compact layout](../references/phone-pair.png), [permission recovery](../references/camera-denied.png). Without a camera, remove Scan and retain both secondary import actions above the text field.

- [x] A camera-capable extension shows **Scan QR code**, **Import QR image**, **Read clipboard** in that order. Popup and management-page entry points expose the appropriate controls. Unknown permission may resolve on deliberate Scan; opening Pair is prompt-free.
- [x] Complete capture from the popup entry even if the browser requires transfer to a persistent visible extension page for permission or capture. Carry the user’s intended task and draft through a needed handoff. Define one live owner throughout and return to an actionable Pair task on cancellation.
- [x] Capture/decoding stays with the visible host. The existing background/offscreen network action accepts the decoded target exactly once. Permission denial, popup closure, management navigation or obsolete owner results release capture without a stray request.
- [x] Image import still accepts a saved QR, clipboard read handles empty/denied reads, manual paste remains available and failures do not report successful Pairing.
- [x] Exercise the installed/unpacked extension from both entry points with camera permission handling, a decoded target and release after close. Capture a compact view with a camera, a camera-free Chrome form and the management view. Compare method order and wrapping against the frozen references.

## Answer

Integrated in `1df40aead46850d4fd1495ea2f9444ce9555c474`, `89a2b2c9d7340619187941401aa06ebbb82256b4`, and `603dbaaa902dca361f95d894a5af1c274f7ab582`. The toolbar popup opens a visible management tab with the exact draft. Chrome retains image import, clipboard read and manual entry. Installed Chrome verified both camera entry points, permission refusal, track release on Cancel, and capture-lock release on tab close. Mounted coverage verifies absent-camera layout, overlapping handoff recovery and retirement on user navigation. Both final review axes passed. See `.local/pairing-dialogs/evidence/05/` and `.local/pairing-dialogs/evidence/final-review/`.
