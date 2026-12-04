# 10: Qualify Settings export and same-grant continuity

**What to build:** Demonstrate both user-visible outcomes on production-equivalent Electron, Chrome and native Android builds using a controlled relay.

**Blocked by:** 06, 07, 08, 09

**Status:** resolved

- [x] Inspect a real saved, downloaded or shared file after restart at the default level, including unrelated feature events, source coverage and preserved sign-in outcomes.
- [x] On every runtime discard a committed refresh response, recreate the owning process, complete an authenticated operation, and establish the identity of the original grant with controlled relay evidence.
- [x] Exercise mixed versions, interrupted enrollment, successor-write loss, expiry and revocation. Run canonical client and relay checks and record qualified revisions and any unverified runtime separately.

## Comments

2026-12-03 — Coordinator claimed for implementer `qualify_clients` after 06–09 resolved.

2026-12-03 — Initial qualification record integrated at `bea63b62d87983d3ac734a1ec4b44212b40fadde` for client `ce11d7713bbb711e4f060e6b48c9f6f56ff619d9` and relay `8232105f2e35347a2c6cfe90d85cc4303ea550ad`. Actual Settings reports from Electron, Chrome and native Android and controlled same-grant restarts were independently reviewed. The whole-spec review identified remaining actual-report later-outcome and Android successor-write evidence.

2026-12-04 — Updated [qualification record](../acceptance.md) integrated at `45d0b0d9e3dba28185591829aeb62fb3da869df5`. Actual post-restart exports retained the original prompt and later authenticated outcome on all three clients. The final frozen Android app recovered the original persisted grant after real successor-write failure and process recreation. Verification used client app `76f4c4e22c31462b990155ea323607388625f701` and relay `8d40f20cf4b032af392b9c839e412ae1c908cacf`. The final client constructor refactor at `edf3cf7b794df0e54215928c5d34b89a71b10772` preserves v1 ready-record bytes, independently verified. See local `evidence/final-remediation/final-merger-review.md`, the final two-axis review, and canonical check logs in `artifacts/`.

2026-12-04 — Resolved. Both review axes are closed. Exact client code commit `edf3cf7b794df0e54215928c5d34b89a71b10772` passed canonical `npm run verify`; exact relay `8d40f20cf4b032af392b9c839e412ae1c908cacf` passed canonical routine and race. The [qualification record](../acceptance.md) links the same-grant and Settings checks to the native and browser fixture receipts.
