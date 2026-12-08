# 04: Scan a Pairing Target in Electron

**What to build:** A desktop user can click Pair and scan with a built-in or connected camera. A camera-free installation opens a usable text form. Use the shared camera contract delivered in 03.

**Blocked by:** 03 — Offer live scanning by capability on Android.

**Status:** resolved

**Visual targets:** [Wide camera form](../references/pair.png), [camera-free form](../references/text-only-pair.png), [compact window](../references/phone-pair.png), [permission recovery layout](../references/camera-denied.png). Use desktop-specific permission guidance.

- [x] Project actual host capability into the shared Pair form. A wired scanner and a known camera expose Scan on first open; a known absence yields the text-only layout. Re-evaluate capability when relevant device/permission state changes.
- [x] User activation is the camera acquisition boundary. Integrate permission checks/requests with the owning Electron document and packaging requirements; preserve existing Electron main/preload module boundaries. No extension or Android-only instructions appear in the desktop task.
- [x] A valid QR uses the same validation, submission and immediate feedback as paste. Self-target, malformed payload, denial, removal/busy and cancellation do not submit a successful request. Returning to text retains an edited draft.
- [x] Close, window teardown and owner replacement stop capture and retire late callbacks. Reopening can start a fresh scan. A narrow Electron window uses the same compact layout as other hosts.
- [x] Demonstrate the packaged Electron flow with a camera, including decoded target, denied or unavailable recovery and stream release. Compare wide/compact and camera-absent UI with controlled observations in the mounted harness.

## Answer

Integrated as `45be30e9c5b3ca6a8cffce9f3f3536481a3742ec`. The packaged workspace uses its camera only after Scan. The native close handler releases the live stream before hiding the window and restores the retained draft on reopening. A local packaged recipient supplied the signed QR and approved the real Trust Request, after which the initiator showed confirmed pairing. Scoped review found no blockers. Sixteen mounted and thirty focused Jest tests passed, alongside workspace typechecks and visual checks. See `.local/pairing-dialogs/evidence/04/`.
