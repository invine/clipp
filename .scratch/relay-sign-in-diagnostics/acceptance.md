# Local qualification for relay sign-in diagnostics

| Input | Qualified revision |
| --- | --- |
| Clipp | `ce11d7713bbb711e4f060e6b48c9f6f56ff619d9` |
| Relay | `8232105f2e35347a2c6cfe90d85cc4303ea550ad` |

The three local runtime fixtures verified Settings reports and same-Login-Grant recovery after a committed reply was lost. The relay observation compared the original and recovered persisted grant identities through authenticated Relay Discovery. The local runs used disposable profiles, synthetic credentials, fixture TLS, and PostgreSQL 18.7. Evidence names below are relative to the effort’s local `evidence/ticket-10/` directory unless otherwise specified.

## Settings reports after restart

| Runtime | Observed in the actual report at Info after restart |
| --- | --- |
| Electron 43.4.0 | Saved report from the built main, preload and renderer using a controlled save dialog. Earlier main and renderer rows included Clipboard History. The earlier sign-in decision and rendered action survived another process restart. See `electron-incidents-after-restart.txt` and `electron-settings.log`. |
| Chromium 143.0.7499.4 | Download from the built MV3 extension with earlier worker, offscreen, and extension UI rows. The earlier Clipboard History row, sign-in decision and rendered action survived a new browser process on the same disposable profile. The fixture also checked retained verbosity and unavailable-source reporting. See `chrome-incidents-after-restart.txt` and `chrome-settings.log`. |
| Android API 35, AOSP WebView 124.0.6367.219 | The frozen acceptance app’s offline Sharesheet opened with one report. PID 2243 changed to 3180. Earlier native continuity and WebView Clipboard History rows survived, along with the original sign-in decision and rendered action. Back returned to the chooser-opened status. See `android-after-restart.txt` and `android-settings-restart.log`. |

Each report included runtime and source coverage. The checks used synthetic clipboard input and a configured fixture relay without a saved credential to record the missing-credential decision. The saved reports excluded the synthetic clipboard value, endpoint, and configuration name. A focused incident regression separately verified retention of a later authenticated outcome across reopening. The final Settings files demonstrate preservation of the earlier sign-in decision and rendered action.

## Login Grant continuity

| Runtime | Controlled observation |
| --- | --- |
| Electron | Three cases passed after dropping a committed reply, rejecting a successor SQLite write, and dropping consecutive refresh/recovery replies. Fresh Electron owners used production auth, the production SQLite adapter, Electron safeStorage with its mock keychain, and production Discovery. See `electron-real-relay.log`. |
| Chromium | Three interruption cases passed after dropping a committed reply, rejecting a successor worker-storage write, and dropping consecutive refresh/recovery replies. A fourth run preserved ordinary refresh against a 405 legacy capability fixture. New persistent browser processes reopened the same synthetic profile. See `chrome-real-relay.log`. |
| Android | The frozen app used its bundled Activity and WebView, native Keystore, and production HTTPS bridge. One lost reply yielded one rotation and one recovery across PIDs 3720 and 3862. Losing the first recovery reply as well yielded one rotation and two recoveries across PIDs 3985, 4105, and 4228. Each ended with one authenticated Discovery on the original grant. Instrumentation seeded the predecessor and trusted the exact fixture certificate inside the test process. See `android-real-relay.log`. |

The 97 focused client assertions covered interrupted enrollment, successor-write failure, legacy behavior, and incident retention at their respective seams. The exact-revision relay PostgreSQL tests exercised interrupted enrollment, legacy replay, idle and absolute expiry, revocation, account hold, and suspension. Eleven native Android report and Keystore tests also passed on the frozen pair. The app and test APK digests matched both the on-device hashes and frozen provenance. See `focused-regressions.log`, `android-native-regressions.log`, `android-installed.sha256`, and `android-candidate/app-acceptance.apk.provenance.json`.

## Repository verification and scope

The coordinator records the exact canonical checks in the local effort’s `artifacts/client-integrated-verify.log`, `artifacts/relay-integrated-routine.log`, and `artifacts/relay-integrated-race.log`. The separate relay PostgreSQL and migration receipt is `artifacts/relay-integrated-postgres.log`. The built-runtime replays used Node 26.14.0, npm 11.21.3 and Go 1.27.4. The Android candidate used an independent offline lockfile installation and JDK 21.

The Android share observation ended at chooser handoff. Hosted OAuth consent, real-account signup, normal production keychain permission prompts, physical Android hardware, end-to-end Relay Session establishment, and relayed application data transfer remain unqualified by these controlled tests.
