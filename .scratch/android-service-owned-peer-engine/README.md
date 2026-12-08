# Android service-owned peer engine prototype

**Owning repository:** client (Clipp)

**Canonical feature directory:** client:`.scratch/android-service-owned-peer-engine/`

Clipp owns the Android implementation and peer acceptance. The physical target is the OnePlus 7 Pro connected to the Mac. The existing relay and a paired Electron installation are test counterparts. The [prototype spec](./spec.md) builds on the [Galaxy investigation](../android-background-continuity/background-connection-options.md). The [decision record](./decisions.md) explains why the prototype starts with the shared JavaScript engine and what remains to verify on the OnePlus.

## Tickets

| Ticket                                                                                                                              | Blocked by |
| ----------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| [01 — Prove service-owned JavaScript and WebRTC Direct on the OnePlus](./issues/01-prove-service-owned-javascript-webrtc-direct.md) | None       |
| [02 — Receive a live Clip before unlock using the existing pairing](./issues/02-receive-live-clip-before-unlock.md)                 | 01         |
| [03 — Send from another app and reconcile Clipboard History while locked](./issues/03-send-clips-and-reconcile-while-hidden.md)     | 02         |
| [04 — Recover the relay route and honor user controls](./issues/04-recover-relay-route-and-honor-controls.md)                       | 02         |
| [05 — Measure eight-hour screen-off continuity and battery cost](./issues/05-measure-oneplus-screen-off-continuity.md)              | 03, 04     |
