# 06: Reduce Chrome background work across worker restarts

**What to build:** Keep Clipp reachable with the popup closed while letting the Manifest V3 worker suspend and reducing optional offscreen networking during inactivity or network loss.

**Blocked by:** 01, 02

**Status:** resolved

- [x] Demonstrate quiet and offline behavior using supported signals without extra privileged permissions, polling to keep the worker alive or treating permanent offscreen invisibility as sleep.
- [x] Receive a live Clip with the popup closed. Restart the worker with an existing offscreen document and verify no duplicate session, retry loop or reset of healthy backoff from routine status requests.
- [x] Lose the document and recover on supported activation. Simulate stale messages, network return and explicit sharing during backoff. Confirm exactly one current owner and successful delivery.
- [x] Preserve manual capture, Auto Sync, Share Now, credential isolation and history repair. Verify behavior against the existing runtime recovery and offscreen bridge tests.

## Comments

Integrated the Chrome source change `47e7902b0d49abdbabab48101626543a22834a76` at `900e7ee1af4224f333ee13f0f49f46b13ebc022d`. The merger’s 32 focused tests covered startup, recovery, generation fencing, peer and Clip bridges, credentials, and identity reset. The production background fixture also delivered a live Clip with the popup closed and preserved clipboard contents during history reconciliation.

In Chrome for Testing 143 using a clean profile and a 42-second debugger-disconnected idle window, the candidate worker suspended and the existing offscreen document was reused on activation. The baseline worker remained active during that window and replaced its offscreen document after a forced worker restart. A separate real-browser restart confirmed that the candidate worker session changed while the document stayed the same.
