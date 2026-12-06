# Android service peer host probe

The isolated acceptance APK can run an opt-in host probe from the Android foreground service. It starts the shared Node libp2p engine with two ephemeral Device Identities, then establishes a WebRTC Direct connection over loopback. It keeps relays, multicast discovery and the WSS listener disabled. The foreground service binds a private `:peer_host_probe` worker and reports a fixed numeric result after the worker exits. Each start uses a fresh process because node-datachannel 0.33.5 holds references to its first V8 isolate. The acceptance APK carries the probe assets and native libraries when both Gradle properties below are set. A Trusted Device exchange over a controlled relay and an in-place upgrade require the physical ticket 01 qualification.

The pinned [Node.js Mobile 24.22.1-0 Lite archive](https://github.com/fogtape/nodejs-mobile/releases/tag/v24.22.1-0) includes the ARM64 Bionic runtime and headers. The bundler selects the Node exports of the shared engine. It uses the Android ARM64 `node-datachannel` archive at the version and SHA-512 locked by libp2p. The native add-on is loaded from the APK’s installed library directory. The packager declares its explicit dependency on `libnode.so` so the Bionic app linker can resolve N-API symbols.

Run the build-and-loopback test on a workstation with the npm dependencies installed.

```sh
node --test apps/android/peer-engine/host-probe.test.mjs
```

With the two dependency archives, `patchelf` on `PATH`, and the NDK r28c ARM64 compiler, prepare a fresh prototype staging directory. Pass absolute paths throughout.

```sh
node apps/android/scripts/prepare-service-peer-host.mjs \
  /path/to/nodejs-mobile-android-lite-24.22.1-0.zip \
  /path/to/android-arm64-0.33.5.tgz \
  /path/to/ndk/toolchains/llvm/prebuilt/darwin-x86_64/bin/aarch64-linux-android24-clang++ \
  /path/to/new-peer-host-directory

cd apps/android/android
./gradlew -PclippAcceptance -PclippPeerHostProbe=/path/to/new-peer-host-directory \
  :app:assembleAcceptance :app:assembleAcceptanceAndroidTest
```

On an isolated ARM64 acceptance installation, run `com.clipp.app.BackgroundPeerHostProbeTest`. The test observes two successful start and Stop cycles with fresh worker processes while the main Activity stays closed. The result is also available from Android logcat under the tag `ClippPeerHostProbe`.

| Result | Meaning                                                                                                   |
| ------ | --------------------------------------------------------------------------------------------------------- |
| 0      | Node loaded the pinned add-on and negotiated a loopback WebRTC Direct connection using the shared engine. |
| 11–14  | Native Node initialization, environment creation, entry load or event-loop failure, respectively.         |
| 15     | The WebRTC module or its native binding failed to load.                                                   |
| 16     | Shared engine startup or the loopback WebRTC Direct exchange failed.                                      |
| 17     | The APK assets or JNI bridge could not be loaded.                                                         |
| 18     | The worker failed to start, bind, finish or exit within the probe deadline.                               |

## Controlled managed relay

The relay fixture uses the Android adapter with the shared managed relay controller and two ephemeral Device Identities. It checks that both reach ready with one selected Relay Session each, then sends one authenticated Live Clip through a relay circuit. The Go fixture observes both accounts' authentication and accounting, WSS-first dialing and session cleanup. Its fallback case resets the first WSS authentication exchange before accepting WebRTC Direct.

Use a disposable ARM64 API 31 AVD with clipboard sharing disabled. Build and sync the Android workspace from an isolated client checkout, and prepare the native runtime directory above. Set `ANDROID_HOME` to the SDK with Platform Tools and Build Tools 35.0.0, and `JAVA_HOME` to JDK 21. Supply the fixture with a current worker build via the client checkout's runner.

```sh
export CLIPP_ANDROID_FIXTURE_SERIAL="emulator-<port>"
export CLIPP_ANDROID_FIXTURE_AVD="<owned-avd-name>"
export CLIPP_ANDROID_FIXTURE_RUNTIME=/path/to/prepared-peer-host-directory
export CLIPP_ANDROID_FIXTURE_ARTIFACTS=/path/to/private-artifacts
export CLIPP_ANDROID_RELAY_FIXTURE="$PWD/tests/harness/androidServiceRelayFixture.mjs"

go -C /path/to/clipp-relay test -overlay /path/to/private-overlay.json \
  ./internal/relay -run '^TestServiceOwnedAndroidRelayFixture$' -count=1 -v
```

The private Go overlay uses the relay's existing production-handler fallback fixture with WSS and WebRTC Direct enabled. It passes the loopback discovery URL, numeric WSS port, and expected family (`websocket` or `webrtc-direct`) to the runner, with the two PEM fixture certificates in `NODE_EXTRA_CA_CERTS`. It advertises WSS at `/dns4/localhost/…/tls/ws` and maps the WebRTC Direct listener to the emulator host alias `10.0.2.2` with the listener's actual port, certificate hash and Peer ID. The runner installs a distinct frozen acceptance APK for each case and removes its own reverse ports after the test. On Android, the dedicated probe worker installs the two fixture certificates in its Node TLS trust store.

The runner selects `BackgroundPeerHostProbeTest#foregroundServiceExchangesAnAuthenticatedClipOverTheControlledRelay`. Consult the private run record for the tested overlay, signed APK hashes, and relay and instrumentation receipts. Use the loopback method `foregroundServiceCanRestartTheBundledPeerEngineWithoutAnActivity` on an acceptance APK built without the relay fixture assets.

| Result | Managed relay diagnostic                                                            |
| ------ | ----------------------------------------------------------------------------------- |
| 20     | Both peers authenticated and one Live Clip arrived over the selected relay circuit. |
| 22     | Scoped TLS discovery failed.                                                        |
| 23     | The service could not retain the expected authenticated relay route.                |
| 24     | A matching Live Clip and relayed peer connection were unavailable.                  |
| 25     | A relay or peer-engine cleanup operation failed.                                    |
