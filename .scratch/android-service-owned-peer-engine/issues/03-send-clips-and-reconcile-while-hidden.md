# 03 — Send from another app and reconcile Clipboard History while locked

**What to build:** Let a user send selected text from another app without opening Clipp’s main Activity. Let a reconnecting Trusted Device receive an eligible Clip from the locked OnePlus 7 Pro.

**Blocked by:** 02 — Receive a live Clip before unlock using the existing pairing.

**Status:** claimed

**Owner:** ticket03 (claim `android-peer-engine-03`)

- [ ] With the service active, use Send with Clipp from another app. Observe one Local Clip in shared Clipboard History and one delivery at Electron while Clipp’s main Activity stays stopped. Verify retrying the accepted share preserves its Clip ID.
- [ ] Exercise the Sharesheet and text-selection entry points. Preserve the existing Share Now behavior when Auto Sync is paused, including its one-Clip scope. Explicit sharing uses the text the user supplied.
- [ ] With Auto Sync enabled, prepare an eligible phone Clip that Electron is missing, lock the phone, then reconnect Electron. Verify Electron receives the same Clip ID through Clipboard History Reconciliation before unlock. Confirm a repeat reconciliation is idempotent and leaves the receiving system clipboard intact.
- [ ] Record the Activity lifecycle for explicit sharing and the lock interval for reconciliation so a foreground launch or delayed delivery is visible in the results.
