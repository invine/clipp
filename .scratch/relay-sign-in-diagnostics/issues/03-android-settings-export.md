# 03: Android Settings export

**What to build:** Open the Android Sharesheet from Settings with one readable file containing both WebView and native troubleshooting events.

**Blocked by:** 01

**Status:** resolved

- [x] Exercise Settings after process recreation in a normal build. Include safe app-wide WebView events and native continuity events, with the correct source and retention scope.
- [x] Use a bounded private cache and temporary read access for a single file. Opening the chooser and cancelling it have accurate UI outcomes.
- [x] Cover default logging, level changes, missing sources, offline use, storage failure and sensitive-value exclusion in the saved and shared data.

## Comments

2026-12-03 — Coordinator claimed for implementer `android_export` after 01 resolved.

2026-12-03 — Resolved at source and FF integration `8eb13f77d7432d0b08aacf3ac6dec69d9aee1207`. Integrated 48 focused tests and the Android web build passed. APK/diff hashes match six native interface tests and actual offline Settings, Sharesheet and report after process recreation. The report retained both sources and Info/Debug events and excluded the synthetic clipboard canary. See local `evidence/ticket-03-merger.md`.
