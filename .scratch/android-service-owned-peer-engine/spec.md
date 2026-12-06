# Android service-owned peer engine prototype

Status: ready-for-agent

## Problem Statement

On the affected Galaxy S25 Ultra, Clipp’s foreground service stayed alive while the hidden Activity’s WebView stopped issuing heartbeat callbacks. A Trusted Device needs to exchange Clips while the phone is being used for something else or is locked. Reopening Clipp to repair Clipboard History leaves a gap in live delivery.

## Solution

Run Clipp’s existing TypeScript peer engine as JavaScript in a runtime owned by the opt-in Android foreground service from enable until Stop. The runtime must execute independently of the Activity’s WebView. Use an already-paired Electron installation to demonstrate what arrives while the OnePlus is locked or Clipp’s main Activity is hidden, what recovers after idle, and whether the user can stop background traffic.

## User Stories

1. As a OnePlus user, I want to update Clipp in place so that the devices I already trust can reach me.
2. As a user, I want my Clips, relay credentials, and preferences to survive the update so that I can use my existing setup.
3. As a user, I want the same connection to serve the visible and hidden app so that pressing Home or reopening Clipp does not interrupt sharing.
4. As a user, I want a live Remote Clip persisted while my phone is locked so that it is available before I reopen Clipp.
5. As a user, I want Clipp to apply an eligible live Remote Clip using the existing clipboard rules so that I can paste it in another app.
6. As a user sharing selected text from another app, I want Send with Clipp to deliver one Local Clip without opening the main Activity.
7. As a user returning to my desktop, I want it to receive an eligible Clip from my locked phone through Clipboard History Reconciliation.
8. As a user, I want imported history to leave my current clipboard intact and duplicate delivery to preserve one Clip ID.
9. As a user, I want Pause and Stop to keep their existing meanings so that I control what can be exchanged in the background.
10. As a user, I want only authenticated Active Members to exchange Clips, including after I revoke a previously trusted device.
11. As a user, I want Clipp to reconnect after a network interruption with my existing Device Identity.
12. As a user, I want connection status to reflect usable Trusted Devices during power restrictions and after recovery.

## Implementation Decisions

### In-place upgrade

On the OnePlus 7 Pro (GM1917), first record baseline behavior with the existing com.clipp.app 1.0.6 (version code 8). Use an in-place update with a compatible signing identity and version code. Verify that Android accepts the replacement and the existing installation retains its data. Preserve Device Identity, Membership View, relay credentials and configuration, Clipboard History, and opt-in state. No re-pairing or clearing app data is part of the demonstration. Use the existing foreground path when background connectivity is disabled. If the experimental engine cannot start, expose the failure and retain a usable foreground path.

### Connection ownership

The service owns the transport, relay authentication and renewal, reservation, peer protocols and reconnect loop for the full opt-in session. The UI sends commands and observes state. Serialize ownership transfer on enable, disable and failure, including late callbacks. The two engines must never concurrently dial as the same Device Identity. Retain one authenticated Relay Session per Relay Configuration and the accepted Android WSS → WebRTC Direct selection. Service health follows its peer engine independently of the renderer heartbeat.

The owner must see current trust, revocation and Auto Sync state, and persist Clip IDs across retries and UI recreation. Maintain one authoritative history across both modes. Keep local clipboard capture focus-gated and preserve explicit Share Now, pending live application, retention and history-import behavior. Preserve explicit Stop, Recents removal, Task Manager stop, force-stop and reboot recovery. Close the service’s sockets before returning foreground ownership.

### WebRTC Direct feasibility

Reuse the shared JavaScript network engine, relay selection, trust checks, Clip protocol and sync logic. Supply Android adapters for service lifecycle, durable storage, clipboard operations and native transport bindings where the existing adapters depend on the Activity. Keep the WebView available for UI.

The first ticket qualifies the JavaScript host. Check that its Node APIs and versions satisfy the resolved Clipp dependencies, package the shared engine and its native WebRTC data-channel binding in the signed app, and verify the service can load them. Use the actual shared engine to establish a foreground control. Then start a fresh phone-to-relay WebRTC Direct connection after the main Activity stops and again after locking, with WSS unavailable for that probe. Confirm relay authentication, the negotiated Android route, and an authenticated exchange with the Trusted Device. Compare an established connection with a fresh dial. Use WSS as a control. If the probe fails, record the failing dependency, loader, handshake, route or power state and assess a compatible host or a narrowly scoped JavaScript adapter. Revisit the language choice only if a demonstrated blocker warrants a new decision.

## Testing Decisions

### Peer-observed acceptance

Use one end-to-end boundary: the updated OnePlus and a real Trusted Device exchanging Clips through a controlled relay. Verify the Android relay leg and lifecycle with content-free timestamps. Reuse the existing Electron forced-relay evidence and Android continuity diagnostics. Check for an existing Trusted Device relationship with Electron and verify a foreground Clip transfer before upgrading. If pairing is needed, establish it before the baseline. Record the OnePlus baseline even if it stays reachable throughout. The existing Android native instrumentation covers pieces of the behavior and provides regression coverage.

- After Home and after lock, send a fresh live Clip from Electron beyond the 106-second failure window measured on the Galaxy. Measure the OnePlus baseline independently. Establish when Android durably accepted it and whether clipboard application succeeded or entered the existing bounded recovery path. Verify the test Clip ID exactly once.
- From another app, send selected text with the main Clipp Activity hidden. Verify the distinct Local Clip at Electron and that the main Activity stayed stopped. Separately, reconnect Electron while the OnePlus is locked and confirm receipt of a pre-existing eligible Clip that Electron was missing. This proves both directions while respecting clipboard privacy.
- Force each Android relay transport separately, then interrupt WSS during normal selection and verify fallback to WebRTC Direct with one retained session. Exercise revocation, Pause, notification Stop and re-enable. Check for duplicate sessions and duplicated Clips on UI recreation and recovery.
- Use USB ADB for setup and the initial locked-screen probe. Record charging and idle state. For the quiet screen-off and battery test, disconnect USB power, observe from Electron, and collect Android diagnostics afterward. Confirm Doze when observed, then test network restoration. Record whether each transfer finished before unlock, after network access returned while still locked, or only after reopening. Compare battery change with the baseline under comparable conditions. Use the existing eight-hour physical check to assess longer runs separately from the first transport proof.

## Out of Scope

Public rollout, a relay protocol change, push messaging, background clipboard polling, and a guarantee of continuous networking through Android power restrictions. Physical acceptance covers the tested OnePlus configuration.

## Further Notes

The [decision record](./decisions.md) records the JavaScript-first choice and the host compatibility evidence. The [existing release gate](../../docs/android-background-continuity-release.md) and [Android relay acceptance notes](../../docs/android-managed-relay-native-acceptance.md) describe the baseline and evidence gaps.
