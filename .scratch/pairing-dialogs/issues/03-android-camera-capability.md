# 03: Offer live scanning by capability on Android

**What to build:** A user can identify a camera-equipped Android installation from its Pair screen, scan a real target once, and recover to text when capture cannot proceed. Exercise a reusable capture/availability contract through the Android adapter, using the established scanner and host lifecycle.

**Blocked by:** 01 — Use another device’s Pairing Target from Pair.

**Status:** ready-for-agent

**Visual targets:** [Scan on compact Pair](../references/phone-pair.png), [camera-free form](../references/text-only-pair.png), [scan task](../references/scanner.png), [denial recovery](../references/camera-denied.png). Use a live camera surface and keep the existing native overlay/back affordances. The static preview QR is illustrative.

- [ ] Project camera capability separately from the platform name, compact width and current permission grant. Share the availability and scan-result contract for other hosts. Known camera absence omits Scan. A permission-gated camera that can be attempted remains discoverable.
- [ ] **Scan QR code** appears above the text field on first open when appropriate. Opening Pair does not acquire a stream or prompt. A user-initiated scan decodes and sends a valid target through the same validated submission as paste, exactly once.
- [ ] Permission denial, no camera, camera busy/unavailable, decode failure and deliberate cancellation have appropriate outcomes. Returning from settings permits a deliberate retry. Manual entry and any existing draft survive failure or cancellation.
- [ ] Back, actual activity stop, close, identity change and adapter disposal release capture and ignore stale frames. Permission UI transitions retain the existing Android lifecycle distinction. Keep Android permission and activity handling local while making host-neutral capture/decode reusable.
- [ ] Exercise both capability variants in the mounted workspace. Run Android host/adapter coverage and a device or camera-equipped emulator journey for opening, granting or denying, decoding, canceling and releasing capture. Attach compact form/denial captures and identify the camera/input used.
