# 02 — Receive a live Clip before unlock using the existing pairing

**What to build:** Deliver a fresh live Clip from Electron to the updated OnePlus 7 Pro while it is locked. Let the service persist and apply the Clip using Clipp’s existing sync rules, with the same Device Identity and Clipboard History the user sees on reopening.

**Blocked by:** 01 — Prove service-owned JavaScript and WebRTC Direct on the OnePlus.

**Status:** claimed

**Owner:** ticket02 (claim `android-peer-engine-02`)

- [ ] Verify the in-place upgrade retained Device Identity, Membership View, relay credentials and configuration, Clipboard History, and opt-in state. With background connectivity disabled the foreground path works. If service startup fails, surface that failure and keep foreground operation available.
- [ ] With Auto Sync enabled, use the same service-owned engine while visible, after Home, while locked and on reopening. Verify one retained authenticated Relay Session per Relay Configuration across Activity recreation and repeated lifecycle events.
- [ ] Send distinct live Clips from Electron after Home and after lock, past the 106-second comparison point in each run. Correlate peer and device timestamps to show Android durably accepted each Clip while hidden, with a single history record per Clip ID after retry and reopen.
- [ ] Persist before clipboard application. Verify successful application and the existing bounded recovery behavior when application is temporarily unavailable. Imported historical Clips leave the current clipboard intact, and local clipboard reads remain gated on Activity focus.

## Comments

- On 2026-12-07, the signed forced WebRTC Direct build received one new Electron Clip as a Live Clip under keyguard at 08:34:30.823 Dubai time. Electron stored each of four follow-up Clips once at about 37, 56, 110 and 116 seconds after lock. All four were absent from locked Android history at their respective readbacks.
- The same-signer trace build reproduced an initial successful Live Clip followed by missed Clips. At 08:39:35.291 Dubai time, OxygenOS `OplusHansManager` froze the Clipp UID in its `LcdOff` scene. Linux reported both the foreground service and the Node worker in `freezer:/frozen` while the phone remained on USB power and Android device idle was ACTIVE. The last worker sample showed about 2 MiB and 111 seconds remaining on the newest relay circuit. Worker samples stopped at the freeze.
- Client source `a73a33d915d76b4ee8bfe2eca811d68e8de1452c` names the OnePlus per-app background activity setting and its battery trade-off in the existing gated troubleshooting help. The existing guidance flag comes from repeated legacy renderer watchdog failures. A silent freeze of the service-owned runtime does not itself set that flag. The guide leaves the per-app setting to the user. `npm run check` passed with 221 Jest suites and 1,794 tests, 133 candidate tests and 133 delivery tests. Integration passed 40 focused Android continuity and help tests.
- The standard signed 1.0.7 (code 9) build with the guidance, SHA-256 `bab84dc63abe102d68c028f11116b29b87670cceb8d462ac0eaf3524c04fd8d5`, was restored in place with keyguard engaged and Wi-Fi enabled. The existing identity, membership, relay configuration and saved sign-in, opt-in and settings, package UID and first-install time were verified. Four migrated Clip IDs and both successful control Live Clip IDs were present exactly once.
- Confirmation of the user's per-app setting change is pending. The planned comparison repeats the locked series with the exact same trace APK and changes only the Clipp app's background activity setting. The Home and locked Live Clip checks past 106 seconds, ownership and session checks across Activity recreation, foreground and startup-failure controls, and clipboard application and bounded recovery checks remain open.
