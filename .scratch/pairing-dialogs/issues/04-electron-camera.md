# 04: Scan a Pairing Target in Electron

**What to build:** A desktop user can click Pair and scan with a built-in or connected camera. A camera-free installation opens a usable text form. Use the shared camera contract delivered in 03.

**Blocked by:** 03 — Offer live scanning by capability on Android.

**Status:** ready-for-agent

**Visual targets:** [Wide camera form](../references/pair.png), [camera-free form](../references/text-only-pair.png), [compact window](../references/phone-pair.png), [permission recovery layout](../references/camera-denied.png). Use desktop-specific permission guidance.

- [ ] Project actual host capability into the shared Pair form. A wired scanner and a known camera expose Scan on first open; a known absence yields the text-only layout. Re-evaluate capability when relevant device/permission state changes.
- [ ] User activation is the camera acquisition boundary. Integrate permission checks/requests with the owning Electron document and packaging requirements; preserve existing Electron main/preload module boundaries. No extension or Android-only instructions appear in the desktop task.
- [ ] A valid QR uses the same validation, submission and immediate feedback as paste. Self-target, malformed payload, denial, removal/busy and cancellation do not submit a successful request. Returning to text retains an edited draft.
- [ ] Close, window teardown and owner replacement stop capture and retire late callbacks. Reopening can start a fresh scan. A narrow Electron window uses the same compact layout as other hosts.
- [ ] Demonstrate the packaged Electron flow with a camera, including decoded target, denied or unavailable recovery and stream release. Compare wide/compact and camera-absent UI with controlled observations in the mounted harness.
