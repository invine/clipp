# 02 — Receive a live Clip before unlock using the existing pairing

**What to build:** Deliver a fresh live Clip from Electron to the updated OnePlus 7 Pro while it is locked. Let the service persist and apply the Clip using Clipp’s existing sync rules, with the same Device Identity and Clipboard History the user sees on reopening.

**Blocked by:** 01 — Prove service-owned JavaScript and WebRTC Direct on the OnePlus.

**Status:** claimed

**Owner:** ticket02 (claim `android-peer-engine-02`)

- [ ] Verify the in-place upgrade retained Device Identity, Membership View, relay credentials and configuration, Clipboard History, and opt-in state. With background connectivity disabled the foreground path works. If service startup fails, surface that failure and keep foreground operation available.
- [ ] With Auto Sync enabled, use the same service-owned engine while visible, after Home, while locked and on reopening. Verify one retained authenticated Relay Session per Relay Configuration across Activity recreation and repeated lifecycle events.
- [ ] Send distinct live Clips from Electron after Home and after lock, past the 106-second comparison point in each run. Correlate peer and device timestamps to show Android durably accepted each Clip while hidden, with a single history record per Clip ID after retry and reopen.
- [ ] Persist before clipboard application. Verify successful application and the existing bounded recovery behavior when application is temporarily unavailable. Imported historical Clips leave the current clipboard intact, and local clipboard reads remain gated on Activity focus.
