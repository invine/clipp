# 02: Chrome Settings export

**What to build:** Download the common report in extension Settings after the extension UI, service worker or offscreen document has been recreated.

**Blocked by:** 01

**Status:** resolved

- [x] Worker, offscreen and extension UI events appear once in a single report, including events from before worker suspension. Collection works without open DevTools.
- [x] Use the shared report, budget and privacy contract. Exercise a worker restart with pending writes, an unavailable producer, verbosity changes, and a download with no relay configured.

## Comments

2026-12-03 — Coordinator claimed for implementer `chrome_export` after 01 resolved.

2026-12-03 — Resolved at source and FF integration `1914cb33d4841095863ebd9b2d10c555b0c356d7`. Integrated focused verification passed 13 tests with open-handle checks. The built Chrome fixture verified offline Settings download, all three producers, durable pre-restart events, unavailable-source reporting, privacy and retained verbosity. The ordinary MV3 relay boundary also passed. See local `evidence/ticket-02-merger.md`.
