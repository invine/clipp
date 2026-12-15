# 05: Make Electron quiet while idle and responsive on resume

**What to build:** Reduce network work on an idle or sleeping computer while keeping tray sharing and local Clipboard History useful without an open window.

**Blocked by:** 01, 02

**Status:** resolved

- [x] Exercise idle, lock, suspend, battery or AC changes, resume and network loss through Electron main. Missing platform signals retain a safe recovery path. Do not add a sleep inhibitor.
- [x] Demonstrate fewer optional probes while idle and no catch-up burst after suspend. Repeated resume and network events produce one recovery with no duplicate listeners after runtime replacement.
- [x] With the window closed and the user active, capture a local copy, deliver a live Clip and preserve local capture with Auto Sync off. Verify Share Now during backoff.
- [x] Restore a route after sleep and verify history repair without changing the system clipboard. Confirm shutdown cancels future work.

## Comments

Integrated as `8fe53a4c7f653d2a03f9737547370025ebb8994e`. The merger passed 46 focused tests across seven suites with Node 24.16.0. The owning-runtime fixture covered offline and suspend gating, one wake or route-change recovery, active tray capture and Share Now, clipboard-safe history reconciliation, and listener removal and replacement. Electron typechecking and production build passed.
