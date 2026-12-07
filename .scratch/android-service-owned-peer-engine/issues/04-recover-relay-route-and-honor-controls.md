# 04 — Recover the relay route and honor user controls

**What to build:** Keep the OnePlus 7 Pro reachable through a usable relay transport after an interruption, and give the user effective Pause, Stop and re-enable controls over the service-owned engine.

**Blocked by:** 02 — Receive a live Clip before unlock using the existing pairing.

**Status:** claimed

**Owner:** ticket04 (claim `android-peer-engine-04`)

- [ ] Prove WSS and WebRTC Direct independently on the Android relay leg. In normal selection, interrupt WSS while hidden and verify a new authenticated Clip exchange over WebRTC Direct. Restore network access and confirm bounded reconnect with the same Device Identity and one retained Relay Session per configuration. Preserve relay refusal and backoff behavior.
- [ ] Show Connected only for usable Trusted Device connections. Exercise Pause and Resume against a real peer and verify their Auto Sync effects. Use a disposable test member for revocation and verify it loses Clip exchange authority.
- [ ] Verify notification Stop disables background connectivity, closes service-owned connections and survives Activity recreation. Ordinary foreground operation works afterward. Explicitly re-enable and exchange a Clip again. Repeated controls and late callbacks preserve sole ownership.
- [ ] Exercise Recents removal, force-stop and reboot recovery under the existing continuity rules. Cover Android 13+ Task Manager stop through applicable lifecycle coverage and record the OnePlus API 31 observations separately.
