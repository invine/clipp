# Energy-efficient sync verification

Baseline source is `00fed68c85765b7ea03654bdb75e79d02add9034`. The comparisons below count attempts in controlled fixtures. Physical power use, real-time delivery latency, and device standby recovery require separate observations.

The final production revision is `9d386cc30d1662b22a6ffa167014f9379b8d1654`. Verification revision `50b1a8653bb01315edd4a84dfa2c480516ad6f12` adds a Chrome acceptance fixture correction and preserves the production source.

## Repository verification

`npm run verify` passed on verification revision `50b1a8653bb01315edd4a84dfa2c480516ad6f12` with Node.js 24.16.0 and npm 11.13.0. All 1,838 Jest tests passed across 224 suites, as did 132 candidate tooling checks, 133 delivery tooling checks, and the Electron, Android web, and Chrome production builds.

The full Jest run emitted a brief shutdown warning and exited successfully. A targeted run with `--detectOpenHandles` passed 201 tests across 11 affected suites and reported no open handles. The packaged Electron Quit smoke and the separately built Android acceptance matrix also passed as described below.

## Scheduled network work

| Controlled workload                                                          | Baseline | Candidate |
| ---------------------------------------------------------------------------- | -------: | --------: |
| Exact lookups for one unreachable Active Member in one simulated hour        |      120 |         9 |
| Dials for that unreachable Active Member in one simulated hour               |      120 |         9 |
| Dials to the healthy direct member in the same hour                          |        0 |         0 |
| Failed legacy relay reservation requests in one simulated hour               |      241 |         9 |
| Managed registration requests with a five-minute lease in one simulated hour |      121 |        31 |

The Active Member run used a fake clock, nominal jitter, and one healthy direct member alongside the unreachable member. The relay fixtures controlled the reservation response and registration lease. Repeat the candidate checks from the repository root with Node.js 24.16.0.

```sh
npm test -- --runInBand \
  tests/core/network/pairedConnections.test.ts \
  tests/core/network/relayLifecycle.test.ts \
  tests/core/network/managedRelayHost.test.ts \
  tests/core/network/managedRelays.test.ts \
  tests/core/network/rendezvous.test.ts
```

The isolated Go and JavaScript fixture transferred Clips before and after relay recovery over TCP, WSS, and WebRTC Direct. The fixture retained one authenticated Relay Session per device. The final three-adapter loopback harness also passed live Clips, missed-history repair without clipboard application, Device Revocation, finite reservation expiry, and offline reconnect.

## Loopback delivery timing

The timing probe used the same three-adapter relay harness on the baseline and final production code `9d386cc`. Each run measured capture to the later receipt of two live copies, then separately measured an explicit reconnect request to the first observation of the missed Clip in History. The history poll was independent of the direct-upgrade assertion.

| Scenario                                                  | Baseline     | Candidate              |
| --------------------------------------------------------- | ------------ | ---------------------- |
| Live capture to receipt, four samples                     | 102–104 ms   | 101–103 ms             |
| Reconnect request to observed missed history, two samples | 6100–6102 ms | 102 ms in both samples |

Both loopback builds met the proposed two-second live and ten-second recovery targets in these runs. The fixture polls at 100 ms. The observations are loopback bounds from an explicit reconnect call. Physical wake and network-restoration times remain outstanding.

## Android wake-lock removal

The frozen Android acceptance APK pair for the final code revision `9d386cc30d1662b22a6ffa167014f9379b8d1654` passed the owning-Activity readiness probe and all 28 native matrix cases on an isolated API 31 ARM64 emulator. The updated cases exercised waiting, Pause, and Stop without a Clipp partial wake lock and verified that the packaged app requests no wake-lock permission. Android web build, Java unit tests, and instrumentation compilation passed.

The [Android release gate](../../docs/android-background-continuity-release.md) gives the build, install, and instrumentation commands. The API 31 matrix required the supported `--timeout 60` bound to finish its single 28-case invocation on this host.

## Android service networking

The acceptance APK with an embedded service worker from `32e6956a0fffe2fa9e9532ea4e7fa6341aa54767` started its foreground service after opt-in on the isolated API 31 emulator. The same private worker stayed running while the Activity was hidden, the screen was off, and the default network was lost and restored. This native smoke used zero paired peers. The service-owned RPC fixture exercised cancellation, duplicate-suppressed recovery and history receipt without clipboard access.

## Chrome worker lifecycle

In Chrome for Testing 143 on macOS ARM64, the baseline and final `9d386cc` runs used fresh profiles, no configured peers, and the popup closed. The browser debugger was disconnected for the 42-second idle window. Each revision was observed once.

| Revision         | Worker after idle window | Offscreen document after worker reactivation   |
| ---------------- | ------------------------ | ---------------------------------------------- |
| Baseline         | Worker still running     | Replaced after a browser-triggered worker stop |
| Chrome candidate | Worker suspended         | Reused after natural suspension                |

An independent controlled browser restart confirmed that the candidate started a new worker session while retaining its offscreen document. The background composition fixture covers live Clip receipt with a closed popup and history recovery without modifying the clipboard.

## Electron and Chrome idle samples

Both desktop pilots ran on macOS ARM64 and AC power with synthetic identities. The Electron profile contained one unreachable Active Member and used the production main process with its window closed. The Chrome baseline and candidate profiles also contained one unreachable Active Member. The Chrome control had extensions disabled. Inputs were synthetic, and every profile was created for the test.

| Runtime and build            |   Samples | Process-tree CPU seconds per sample | Observed idle work                                  |
| ---------------------------- | --------: | ----------------------------------- | --------------------------------------------------- |
| Electron baseline            | 2 × 150 s | 0.46, 0.33                          | 5 retry passes in each sample                       |
| Electron candidate `9d386cc` | 2 × 150 s | 0.30, 0.45                          | 4 retry passes in each sample                       |
| Chrome disabled              |  2 × 60 s | 0.62, 0.31                          | 4 and 6 browser-wide TCP connection events          |
| Chrome baseline              |  2 × 60 s | 1.66, 0.97                          | 4 browser-wide TCP connection events in each sample |
| Chrome candidate `9d386cc`   |  2 × 60 s | 0.68, 0.99                          | 4 browser-wide TCP connection events in each sample |

The Chrome process-tree CPU sample rates were 19–37 seconds/hour with extensions disabled, 58–100 seconds/hour for the baseline, and 41–59 seconds/hour for the final candidate. Chromium's NetLog included browser services in all three conditions. One process exited during each disabled sample, so the sampled process totals may omit some control work. Worker activity was present at the 60-second boundary for both builds with the unreachable member. The shorter tray and popup-closed pilots were affected by host workload variation. Their CPU results are inconclusive, and physical desktop energy remains unmeasured.

## Physical measurement

The first physical Android control ran on a OnePlus 7 Pro (GM1917, Android 12 / API 31, OxygenOS GM1917_11_H.41). The isolated baseline app had Background Continuity off and retained one paired synthetic member. The peer was offline throughout the interval, and the operator temporarily stopped regular Clipp. Before the interval, the test Clip arrived once with both peers connected.

| Physical Android phase                    | Duration      | Battery level | Charge counter     |
| ----------------------------------------- | ------------- | ------------- | ------------------ |
| Baseline build, Background Continuity off | 8 h 4 min 9 s | 100% to 97%   | 4,000 to 3,880 mAh |
| Baseline build, Background Continuity on  | Pending       |               |                    |
| Candidate build, Background Continuity on | Pending       |               |                    |

The control is one whole-phone observation. BatteryStats recorded full Doze about 1 h 5 min into the interval and recorded zero Clipp Background Continuity wake-lock acquisitions. Android reported no charging when the endpoint was captured. The 3 percentage-point and 120 mAh decreases are the control readings. Incremental drain, physical CPU suspend duration, and delivery and recovery timing remain open. See the [measurement plan](./spec.md#energy-and-delivery-evidence).
