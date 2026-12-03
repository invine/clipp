# Decisions

| ID | Source | Disposition | Requirement |
| --- | --- | --- | --- |
| D1 | User, rounds 1–2 | Accepted | Use client evidence to explain the first sign-in prompt and drive fixes for every active-grant case. |
| D2 | User, round 1 | Accepted | Cover Electron, Chrome and Android with common terms and runtime-specific causes. |
| D3 | User, rounds 1–2 | Accepted | Retain bounded, redacted local history across restart by default and provide simple user-initiated extraction and sharing. |
| D4 | User, round 2 | Accepted | Allow coordinated relay changes, recover on the same installation across interruptions, and preserve expiry and revocation. |
| D5 | User, round 2 correction to Q3 | Accepted | Put the single app-wide log export in Settings. Include all client troubleshooting logs. This supersedes placement beside a relay sign-in prompt. |
| D6 | User, round 2 | Accepted | Preserve the last three incidents per configured relay for up to 30 days, including outcomes. |
| D7 | User, round 3, 2026-12-03 | Accepted | Record first-occurrence troubleshooting evidence at the default level. Increasing verbosity adds detail. Export every retained level in a single readable file with timestamps, app version and source component. |
| D8 | User, round 3, 2026-12-03 | Accepted | Keep general logs for seven days or 5 MiB per installation, whichever comes first. State actual coverage and rotation in the export. Preserve D6 independently. |
| D9 | User, round 3, 2026-12-03 | Accepted | Permit a separate recovery secret per Login Grant, scoped to the interrupted exchange. Enroll usable existing credentials during routine refresh. Relay ADR 0001 records the changed assumption and the replay, expiry and revocation requirements. |
