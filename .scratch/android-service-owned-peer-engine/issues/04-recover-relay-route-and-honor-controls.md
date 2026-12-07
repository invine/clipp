# 04 — Recover the relay route and honor user controls

**What to build:** Keep the OnePlus 7 Pro reachable through a usable relay transport after an interruption, and give the user effective Pause, Stop and re-enable controls over the service-owned engine.

**Blocked by:** 02 — Receive a live Clip before unlock using the existing pairing.

**Status:** claimed

**Owner:** ticket04 (claim `android-peer-engine-04`)

- [ ] Prove WSS and WebRTC Direct independently on the Android relay leg. In normal selection, interrupt WSS while hidden and verify a new authenticated Clip exchange over WebRTC Direct. Restore network access and confirm bounded reconnect with the same Device Identity and one retained Relay Session per configuration. Preserve relay refusal and backoff behavior.
- [ ] Show Connected only for usable Trusted Device connections. Exercise Pause and Resume against a real peer and verify their Auto Sync effects. Use a disposable test member for revocation and verify it loses Clip exchange authority.
- [ ] Verify notification Stop disables background connectivity, closes service-owned connections and survives Activity recreation. Ordinary foreground operation works afterward. Explicitly re-enable and exchange a Clip again. Repeated controls and late callbacks preserve sole ownership.
- [ ] Exercise Recents removal, force-stop and reboot recovery under the existing continuity rules. Cover Android 13+ Task Manager stop through applicable lifecycle coverage and record the OnePlus API 31 observations separately.

## Comments

- On 2026-12-07 the standard OnePlus build received one control Live Clip at 11:26:24.169 Dubai time, 2.89 seconds after Electron sent it. The phone had no default network at 11:26:26.879 and Wi-Fi was restored at 11:26:43.457. The same service worker re-authenticated over WSS at 11:27:01.580 and the Trusted Device circuit was available by 11:27:03.109. Electron sent a distinct Live Clip at 11:27:23.127 and Android recorded it exactly once by 11:27:24.985. Keyguard stayed engaged. MainActivity was retained in its resumed lifecycle state beneath keyguard with no window focus. Device Identity, relay authentication and configuration, and app settings were verified afterward with Wi-Fi enabled.
- In the independent controlled Go relay fixture, an established WSS session was interrupted and the same identity selected WebRTC Direct. The replacement reached Ready after 1.046 seconds, and the recovered Live Clip arrived after 1.102 seconds. Four Live Clips crossed the relay during the trial, including delivery after Pause and Resume. The fixture verified one retained authenticated session and that revoking a disposable identity through Identity Manager blocked its Clip exchange. The focused control and transport checks passed 239 tests across 12 suites.
- On isolated API 35 ARM64 AOSP, the foreground service showed Waiting with zero usable Trusted Devices. The Task Manager-equivalent `cmd activity stop-app` recorded USER REQUESTED / STOP APP for app and worker. Both processes and the foreground service stayed absent for 11 seconds. A visible reopen started new processes and the worker reached Ready. After an actual reboot Android posted a reconnect notification while the app, worker and foreground service were stopped. Tapping it reopened Clipp and the worker reached Ready.
- The real API 35 foreground notification Stop persisted background mode disabled and user-stopped, then removed the worker, foreground service and notification. Actual Recents removal and a distinct recreated Activity did not restart the worker or service. Explicit re-enable and Recents removal while the service is active remain separate checks. These results describe the emulator controls. The OnePlus uses API 31 and its lifecycle checks are still open.
- The same-signer controlled WSS interruption diagnostic APK, SHA-256 `ae1473ed6c4054ca483fee575928058f117583eae1a3bb4a0ef3d76970f2c074`, is ready for physical testing. It has not been installed on the OnePlus. The physical Wi-Fi outage verified recovery to WSS. A controlled WSS interruption and physical WebRTC Direct fallback with a paired exchange remain open.
