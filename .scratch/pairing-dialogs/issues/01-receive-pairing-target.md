# 01: Use another device’s Pairing Target from Pair

**What to build:** Open the receiving form directly from the existing Pair button in all three hosts. A person can submit text, use the Android scanner already offered by the host, or use the extension’s existing image/clipboard imports. The immediate result is visible and editable input survives recoverable failures.

**Blocked by:** None (can start immediately).

**Status:** resolved

**Visual targets:** [Wide Pair](../references/pair.png), [compact Pair](../references/phone-pair.png), [text only](../references/text-only-pair.png), [Chrome method order](../references/chrome-camera.png), [editable error](../references/invalid-draft.png), [1100](../references/1100-pair.png) / [1101](../references/1101-pair.png). Use the [shared measurements and comparison rules](../visual-reference.md). Camera affordances follow the capabilities the host supplies in this slice.

- [x] One activation of Pair opens **Pair another device**. Match the heading, lead, method order, form labels and button hierarchy. Preserve existing toolbar accessible names and IDs used for focus restoration.
- [x] Every host supports text input and **Send pairing request**. Render available scan/import actions above it. Omit the separator when text is the only method. Chrome image import and clipboard read report read/decode/permission errors and keep manual text available.
- [x] Valid submissions invoke the existing runtime Pairing action once. Invalid, self-target, offline and unconfirmed outcomes preserve useful feedback. A pending operation suppresses duplicate sends. A late result cannot overwrite a newer draft.
- [x] Close/reopen retains the draft in the existing session. Explicit discard clears it. Escape/host Back and keyboard focus return to the proper owner. Form input and submit remain reachable with the on-screen keyboard.
- [x] The shared task composition supports full-screen through 1100 usable pixels and a centered dialog from 1101. Match desktop and compact captures including an open-draft case. No changes to the Devices inventory or Trust requests surface.
- [x] Update the mounted submission, navigation and existing import journeys to use the real toolbar entry and check visible results. The durable peer-specific outcome view belongs to 06.

## Answer

Integrated as `bc2f1488b4a51f3870bfa471b35bdeb0623f7b3e`. Pair opens the shared receiving form and retains the existing validated action and imports. Scoped Standards and Spec review found no blockers. The exact combined source passed 20 mounted behaviors, seven visual captures, typechecking, and the Electron-profile navigation journey. See the coordinator evidence in `.local/pairing-dialogs/evidence/01/` for run details.
