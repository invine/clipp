# 01 — Prove service-owned JavaScript and WebRTC Direct on the OnePlus

**What to build:** Run Clipp’s shared JavaScript peer engine in the existing foreground service and use it to reach a paired Electron Trusted Device through a controlled relay while the OnePlus 7 Pro is locked.

**Blocked by:** None (can start immediately).

**Status:** claimed

**Owner:** ticket01 (claim `android-peer-engine-01`)

- [ ] Before the first update, confirm the existing `com.clipp.app` installation and Electron pairing. Establish pairing if needed. Record a foreground transfer, Home and locked-screen observations, and a quiet unplugged battery baseline usable by ticket 05. Record actual power and network conditions. The known starting installation is 1.0.6, version code 8, on Android 12/API 31.
- [ ] Install a signing-compatible update in place. Load the actual shared engine and native ARM64 WebRTC data-channel binding from a compatible embedded JavaScript host in the service. Verify the same Trusted Device recognizes the phone after the update.
- [ ] Demonstrate an authenticated foreground exchange. During the opt-in probe the service is the sole engine using the phone’s Device Identity. Use WSS as a control and verify that a renderer heartbeat is unnecessary for the service to handle traffic.
- [ ] Force the phone-to-relay leg to WebRTC Direct. Exercise an established connection after Home, then a fresh dial with the main Activity stopped and another with the phone locked. Verify the negotiated Android transport, authenticated relay session, peer circuit and successful exchange at Electron before reopening or unlocking.
- [ ] Record the tested host, binding and build, plus content-free lifecycle and transfer timestamps. If blocked, identify the failing dependency, loader, handshake, route or power state and assess a compatible JavaScript host or narrow adapter. A WSS-only pass leaves the WebRTC Direct criterion open.

## Comments

- 2026-12-06, coordinator. The OnePlus still has `com.clipp.app` 1.0.6 (code 8) on Android 12/API 31. Its installed signing certificate matches the Mac's default Android debug key. The phone reported a Ready relay. Electron reported **Login needed: No saved sign-in**, and neither endpoint showed a connected Trusted Device. The peer transfer and unplugged baseline remain open.
- The isolated ARM64 API 31 acceptance APK reached the shared Clipp peer engine from the foreground service with MainActivity closed. The embedded Node.js Mobile 24.22.1-0 loader ran the locked Android `node-datachannel` 0.33.5 binding after packaging `libnode.so` as an explicit native dependency. Reloading the add-on into a second V8 isolate in the same process crashed. A fresh private worker process allowed two successful service cycles with a negotiated loopback WebRTC Direct connection in each cycle.
- The local Go/JavaScript relay controls passed WSS and WebRTC Direct with one retained authenticated relay session per endpoint and one circuit transfer in each case. Physical acceptance still requires the existing identity and credentials, a sole service owner, and an authenticated exchange from the OnePlus through the controlled relay.
