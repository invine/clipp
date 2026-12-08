# 03 — Send from another app and reconcile Clipboard History while locked

**What to build:** Let a user send selected text from another app without opening Clipp’s main Activity. Let a reconnecting Trusted Device receive an eligible Clip from the locked OnePlus 7 Pro.

**Blocked by:** 02 — Receive a live Clip before unlock using the existing pairing.

**Status:** resolved

**Owner:** ticket03 (claim `android-peer-engine-03`)

- [x] With the service active, use Send with Clipp from another app. Observe one Local Clip in shared Clipboard History and one delivery at Electron while Clipp’s main Activity stays stopped. Verify retrying the accepted share preserves its Clip ID.
- [x] Exercise the Sharesheet and text-selection entry points. Preserve the existing Share Now behavior when Auto Sync is paused, including its one-Clip scope. Explicit sharing uses the text the user supplied.
- [x] With Auto Sync enabled, prepare an eligible phone Clip that Electron is missing, lock the phone, then reconnect Electron. Verify Electron receives the same Clip ID through Clipboard History Reconciliation before unlock. Confirm a repeat reconciliation is idempotent and leaves the receiving system clipboard intact.
- [x] Record the Activity lifecycle for explicit sharing and the lock interval for reconciliation so a foreground launch or delayed delivery is visible in the results.

## Comments

- On 2026-12-07, all 87 focused tests passed for selected text and Sharesheet ingress, the single-Clip Share Now override while Auto Sync is paused, and reuse of the prepared Clip ID after a completion failure. History reconciliation coverage verified that repeated import preserves the existing Clip ID and leaves the receiving clipboard untouched.
- Prepared a same-signer 1.0.7 (code 9) diagnostic APK to observe completion and one refusal, SHA-256 `b68c1125f0a76a3ac8ac7ba8d62f404212af7c74ad27d43a84682566cccec4d4`. Its 13 web and worker assets matched the standard APK byte for byte. Temporary diagnostic code was removed from source. The separately signed synthetic sender was built for the two Android entry points.
- The OnePlus owner was away and the device remained behind secure keyguard. Neither fixture was installed. Physical explicit sharing with MainActivity stopped, delivery and retry by the same ID, and outbound reconciliation before unlock remain open.

## Answer

- On 2026-12-07 the physical OnePlus Sharesheet sent the supplied text as one Local Clip, with one matching Live Clip on Electron. A one-shot completion refusal left the prepared Clip ID in the native queue. Retrying and draining the queue preserved that ID and one record at each endpoint. The disposable external sender's text-selection action resolved through `ACTION_PROCESS_TEXT` and delivered the exact selection live once. Native lifecycle logs verified that MainActivity stayed hidden during both transfers and the actual retry. Separate setup briefly brought it into view.
- With Auto Sync paused, explicit Share Now delivered one distinct Clip and left Auto Sync paused. A concurrently tested ordinary incoming Electron Clip stayed absent from Android. Resuming Auto Sync restored ordinary live delivery.
- Two unfixed locked trials left the eligible Clip missing from Electron during 108- and 95-second observations. A Home trace confirmed that Android offered the expected history frame, but the relayed stream failed while connection notifications were coalesced and Electron observed an upgrade. Client commit `e6610599cf600c1a7457fc09467acca652cb587e` gives the snapshot one retry when its first stream fails and a connection event shows a different usable preferred path. The ordinary failure handling and Pause, Stop and membership checks still apply.
- On the fixed same-signer 1.0.7 diagnostics build, SHA-256 `3579c61d7291bc0aa22640fee6012c43f8c456cad3fef18e5580324bb4993b2f`, the new eligible phone Clip was missing from Electron at 22:04:41.329 Dubai time. Keyguard and stopped MainActivity were verified at 22:04:44.364. With the service worker authenticated under normal relay selection, the failed relay snapshot retried on the direct peer path at 22:05:06.075. Electron durably imported one record with the same Clip ID at 22:05:09.085, marked as history rather than live delivery. The receiving clipboard stayed as set before the test. A second complete snapshot containing the Clip at 22:06:37.107 retained one record and its original first-stored time and left the clipboard value intact. The OnePlus remained locked through both receipts.
- The standard same-signer 1.0.7 (code 9) APK, SHA-256 `f803cb70c59597cc8c031b955547ee567887dfcb6aa040e20dcbfe03f56a2602`, was restored in place with keyguard engaged and Wi-Fi enabled. The disposable sender was removed. Identity, membership and pairing, relay configuration and saved sign-in, opt-in and effective Auto Sync were verified. All four Android test Clip IDs remained present once each.
- Exact-source `npm run check` passed with 221 Jest suites and 1,795 tests, 133 candidate tests and 133 delivery tests. The focused Ticket 03 run passed 52 tests. Integration independently passed all 16 history reconciliation tests and verified both signed APKs and their hashes.
