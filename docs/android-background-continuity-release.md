# Android Background Continuity Release Gate

Android Background Continuity is experimental and best-effort. This document is an automated release gate and a template for later physical qualification, not a support claim. Ticket 03 must select and pass its final physical matrix before Clipp describes any observed configuration as qualified.

## Product boundary

- The experiment is opt-in and available on Android 12 (API 31) or later. Clipp remains installable with its existing foreground behavior below API 31.
- On supported Android builds, the foreground service owns the peer worker independently of the Activity. On builds without that worker, Background Continuity uses the existing Activity-owned WebView.
- The service allows the CPU to sleep between transfers. It requests no partial wake lock or periodic wakeup. The legacy Activity heartbeat timeout counts CPU uptime so suspension alone does not expire it.
- Clipboard capture is allowed only while the Activity is resumed and its window is focused. The service never reads the clipboard.
- Doze and OEM power controls can interrupt network access. When execution and connectivity return to a running worker, it reconnects and reconciles eligible Clipboard History. Process pressure, task removal, Task Manager stop, force-stop, and reboot can end the runtime.
- Connected requires a usable authenticated Active Member connection. A running service or relay reservation is insufficient.
- Application-level notification blocking, channel blocking, or runtime permission denial degrades reconnect alerts but does not block opt-in or count as a background-runtime failure.
- Three observed heartbeat-loss failures label the configuration limited and reveal battery-management troubleshooting. Clipp never requests a battery exemption during universal onboarding.

## Privacy-safe evidence

The unified troubleshooting report includes timestamped native lifecycle observations, reconnect durations and recorded power-state changes. It includes the Android release, manufacturer, model, power settings, observed failure count and support state sampled at export. Each existing native diagnostic ring retains at most 512 events. The report combines their retained observations and pairs overlapping rows. Build variants with heartbeat tracing enabled include the bounded native and WebView trace.

On Android 11 and later, export queries [Android’s process exit history](<https://developer.android.com/reference/android/app/ActivityManager#getHistoricalProcessExitReasons(java.lang.String,int,int)>) for the 32 most recent package records. It includes only exits within seven days for the main app (which hosts the foreground service) and the service peer. Compare their UTC timestamps with the last connection, service stop and next startup. Android keeps a limited history. Missing records cannot rule out a process exit.

Each entry shows the [Android reason](https://developer.android.com/reference/android/app/ApplicationExitInfo), signal or exit code when applicable, process importance and last sampled memory in KB (PSS and RSS, zero if unavailable). A signal alone cannot identify who stopped the process. Clipp also terminates its worker during normal shutdown, and some devices report low-memory kills as signal 9. Exit history is queried only for the current export. Clipp does not add it to the stored event rings or the heartbeat failure count.

Settings offers **Export troubleshooting logs** to open the Android Sharesheet with one text attachment. The report excludes raw exit descriptions, crash traces, Clip content, raw share intents, private keys, signatures, Peer IDs, Device Names, Local Device Aliases and protocol frames. Collection and export are local.

## Automated release checks

Use JDK 21 and an isolated, committed checkout with its own `npm ci`. Build one frozen acceptance APK pair into a new directory outside that checkout. The builder rejects a development-server override, records source/toolchain identities, checks both package manifests, and leaves installation to the operator:

```sh
export JAVA_HOME=/path/to/jdk-21
export ANDROID_HOME=/path/to/Android/sdk
export CLIPP_ANDROID_AAPT2="$ANDROID_HOME/build-tools/35.0.0/aapt2"
npm --workspace apps/android run build:native:acceptance-candidate -- --output /absolute/durable/candidate-01
```

Select a fresh, owned API 31+ emulator with host clipboard sharing disabled. Preserve existing phones, guests, packages and settings. Install only `com.clipp.app.acceptance` and `com.clipp.app.acceptance.test` from that frozen directory, using the same explicit serial for both installs and acceptance:

```sh
export CLIPP_TEST_SERIAL=emulator-5556
export CLIPP_ANDROID_CANDIDATE_APK=/absolute/durable/candidate-01/app-acceptance.apk
export CLIPP_ANDROID_EVIDENCE_DIR=/absolute/durable/evidence/android-native
export CLIPP_ACCEPTANCE_STATE_ROOT=/absolute/durable/evidence/native-state
export CLIPP_ACCEPTANCE_EFFORT=your-existing-effort
"$ANDROID_HOME/platform-tools/adb" -s "$CLIPP_TEST_SERIAL" install "$CLIPP_ANDROID_CANDIDATE_APK"
"$ANDROID_HOME/platform-tools/adb" -s "$CLIPP_TEST_SERIAL" install /absolute/durable/candidate-01/app-acceptance-androidTest.apk
npm --workspace apps/android run test:native:instrumentation:focused
```

The focused command observes boot, API/emulator facts, both installed APK hashes, supported WebView diagnostics, target-filtered instrumentation, the owning bundled WebView URL, focused Activity and an observable Tab control change. It then runs the existing durable explicit-text queue/repeated-event native case. The receipt names actual passed tests; this focused result qualifies only that selected device and behavior. Compilation, mock controls, inventory output and package presence do not establish a native pass.

All instrumentation aliases use this same installed-candidate/selected-serial runner. `test:native:instrumentation` and `:matrix` run the finite 28-test matrix declared by `android-readiness.mjs`; `:connected` uses the selected emulator; `:api31`, `:api33`, `:api34`, `:api35`, and `:api36` additionally check the observed API. They neither rebuild nor select a Gradle-managed guest after preflight. Run the matrix for each separately owned target required by the release scope. `npm run release:android` also runs shared tests, lint, web/copy, native unit tests and a release build, and requires these selected-candidate environment variables.

One semantic history covers the Android acceptance family across aliases, output directories, candidate labels and emulator ports. Keep the effort and durable state root for the whole effort. After failure, a retry requires `--diagnostic-change` and `--expected-observation`; five attempts or twenty minutes after the first failure exhaust that batch. Initial setup and successful ordinary expansion exclude setup time until their own first failure. Retain failed receipts and use the shared explicit renewal decision when exhausted. A passed focused run may expand to the same frozen pair's strict matrix superset with its predecessor retained; zero, missing or ignored-only native results cannot establish coverage. Repeating/narrowing successful coverage or changing the pair requires the existing explicit successor policy with the actual new committed revision.

ADB work uses the remaining diagnostic deadline. Cleanup has a separate bounded allowance and removes only runner-created temporary files and force-stops the acceptance package. Cleanup failure cannot pass. The operator retains ownership of emulator lifecycle and the two installed acceptance packages, records their later removal/shutdown, and preserves normal packages and settings. Host/device command output stays in private attempt artifacts; share the concise receipt after checking it.

Coverage is deliberately split at the settled seams:

| Requirement                                                                                                                                                                                                                                                         | Automated evidence                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| API 31+ opt-in, service startup acknowledgement and visible-boundary retry, all notification states/actions, effective notification availability, usable Trusted Device count, heartbeat loss, focus-gated capture, Home/screen-off, task-removal and reboot policy | `tests/android/backgroundContinuity.test.ts`                                               |
| durable selected-text/Sharesheet actions, distinct event identity, newest-only pending live application, at-most-once resume retry, Auto Sync/history/rotation cancellation                                                                                         | `tests/android/clipContinuity.test.ts`                                                     |
| historical reconciliation never writes the system clipboard                                                                                                                                                                                                         | `tests/core/sync/historyReconciliation.test.ts` and runtime conformance tests              |
| Android discovery, absence of wake-lock permission, and cold/warm ingress                                                                                                                                                                                           | `BackgroundContinuityManifestTest` on each selected API 31, 33, 34, 35, and 36 emulator    |
| native foreground notification/actions, absence of a partial wake lock while waiting and paused, heartbeat expiry, task removal, reboot notification, version-appropriate notification degradation, payload-free diagnostics                                        | `BackgroundContinuityLifecycleTest` on each selected API 31, 33, 34, 35, and 36 emulator   |
| 512-event bound, schema allowlist, notification availability independent of the failure counter, repeated-failure qualification                                                                                                                                     | `BackgroundContinuityDiagnosticsTest` on each selected API 31, 33, 34, 35, and 36 emulator |

Do not substitute instrumentation compilation for the selected-device matrix. Record every API result in ticket 04. Notification blocking is exercised on API 31–32-compatible paths; runtime notification-permission denial is exercised on API 33 and later. Task Manager Stop is required only where the platform exposes it, but every API must preserve the user-stop invariant.

## Physical qualification boundary

Ticket 03 deliberately leaves the final physical matrix undecided. OnePlus 7T Pro and Galaxy S25 Ultra are candidate targets only. For every device later selected, record the exact model, Android/ROM build, root state when known, Clipp build/commit, battery configuration, effective notification availability, start/end timestamps, and exported diagnostics. Record the configuration as observed rather than rejecting it before the run. Never paste Clip values or identities into the record.

Run background continuity for at least eight continuous hours. During the run exercise:

1. Foreground launch and explicit opt-in.
2. Home, application switching, screen-off, and a sustained Doze interval.
3. Network loss/restoration and relay loss/restoration.
4. Process pressure without an explicit user stop.
5. Selected-text and Sharesheet ingress while warm, disconnected, and cold.
6. Notification availability enabled and blocked through the controls exposed by that Android release.
7. Back/explicit Activity close and Recents task removal.
8. Task Manager stop where available, force-stop, reopen, and reboot.

For each transition, record only timestamp, action, observed notification/status, reconnect duration, pending counts/presence, and pass/fail. Verify the exported diagnostic schema before attaching it.

For each physical configuration, compare Background Continuity off, the prior build with it enabled, and the candidate with it enabled. Keep the unplugged duration, workload, paired devices, network and power policy matched. Record whole-phone battery and charge-counter change, partial wake-lock time attributable to Clipp, CPU suspend time, and live receipt and history recovery after wake. Measure the first usable Trusted Device connection and Clip receipt while locked and before opening Clipp.

The run passes only if:

- every successfully accepted explicit share remains represented by one durable Local Clip;
- Clipboard History Reconciliation never writes the clipboard;
- pending recovery never applies more than the newest eligible live Remote Clip and never replays a stale value;
- Connected is never visible without a usable Trusted Device connection;
- no clipboard read occurs while the Activity is unfocused;
- notification Stop, task removal, Task Manager stop, force-stop, and reboot respect their documented restart boundaries; and
- notifications, logs, and diagnostics contain none of the prohibited content or identity fields.

An immortal socket is not required. Accurate state, bounded recovery, durable explicit actions, and privacy are required. If a running worker repeatedly fails to recover after execution and connectivity return on a selected device, classify that observed configuration as **limited** or **unsupported**. Experimental API 31+ availability alone is never a qualified-support claim.

## Google Play foreground-service declaration draft

Current Android documentation identifies `remoteMessaging` for transferring text messages between devices to support continuity, requires the `remoteMessaging` manifest type and `FOREGROUND_SERVICE_REMOTE_MESSAGING` permission, and lists no runtime prerequisite. Google Play requires Android 14+ apps to declare each foreground-service type in Play Console with a feature description, deferral/interruption impact, demonstration video, and use-case selection. Play policy also requires the feature to be core and beneficial, user-initiated or perceptible, user-stoppable, time-sensitive to the expected experience, and limited to the necessary duration.

Authoritative references:

- [Android foreground-service types: remote messaging](https://developer.android.com/develop/background-work/services/fgs/service-types#remote-messaging)
- [Play Console foreground-service declaration requirements](https://support.google.com/googleplay/android-developer/answer/13392821)
- [Google Play Device and Network Abuse policy: foreground services](https://support.google.com/googleplay/android-developer/answer/16559646)

Suggested declaration:

**Functionality:** Clipp's core purpose is peer-to-peer text and URL continuity among a user's Trusted Devices. After the user explicitly enables experimental, best-effort Android Background Continuity on Android 12+, a foreground service runs Clipp's peer worker independently of the Activity on supported builds. Android 14 and later use the declared `remoteMessaging` service type; Android 12 and 13 use the compatible legacy foreground-service start. This lets newly received live text reach Android and lets explicitly shared text remain available to the user's other devices. The Activity remains the only clipboard capture owner, and only one runtime owns the network at a time. The service collects no telemetry.

**User initiation and visibility:** The mode is disabled by default and starts only from a visible in-app opt-in after reliability, privacy, notification, battery, and clipboard-focus limits are explained. Android shows an ongoing, content-free status notification with Pause, Resume, Stop, and reopen actions. Stop disables the persisted opt-in before ending the service.

**Impact of deferral or interruption:** Deferral or interruption makes Trusted Devices temporarily unreachable, delays live cross-device text continuity, and can require the user to reopen Clipp. Accepted explicit shares remain durable locally for later normal delivery. The notification reports connectivity only when the running peer engine has a usable Trusted Device connection.

**Demonstration video:** Show first launch with the setting disabled; open the explanatory setting; opt in; show the ongoing notification and state changes with a connected Trusted Device; use Pause, Resume, and Stop; reopen and explicitly restart; show selected-text or Sharesheet ingress; then demonstrate runtime loss producing Disconnected/reconnect guidance without showing any Clip value or identity.

This draft is evidence for submission, not a guarantee of Play approval. Recheck the linked policy pages at release time.
