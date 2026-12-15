# 01: Navigate and edit Settings through one accordion

**Status:** resolved

**Claim:** settings-navigation-20261211-01, coordinator /root, owner /root/accordion

**What to build:** A Clipp user opens Settings, expands a named category, changes a real preference and sees its result. People arriving from an issue or task land directly on the setting they need. Use the reviewed design with Clipp's existing header and controls.

**Blocked by:** None (can start immediately)

- [x] First entry opens General. The headings are General, Appearance, Clipboard History, Connections and Advanced. Selecting a heading opens only that panel. Selecting it again collapses it. The accordion is the only category navigation at every supported size.
- [x] General exposes Auto Sync, unpinned history retention and diagnostics. Appearance alone offers System, Light and Dark. The controls use existing persistence, runtime availability, pending states and recovery feedback. Both retention entry points read and update the same preference.
- [x] Connections and Advanced retain supported actions, including background continuity, notifications, relay navigation, sharing lifetime, issues, local history and identity management. Destructive actions retain production confirmation and return behavior.
- [x] A targeted entry opens the corresponding panel before moving focus. Keyboard users can toggle headings with Enter and Space; assistive technology announces expansion, and tabbing skips collapsed content.
- [x] Demonstrate changing appearance, reopening Settings through a recovery target, and a representative preference save failure in the shared workspace browser harness. Compare the result with the final Sections reference on narrow and wide screens.

## Answer

General opens on first entry. Enter and Space toggle a single section, and targeted entries open the section before focusing its control. Appearance owns all three theme choices. The browser suite exercised both retention entry points, save failure, recovery and task return. Phone and desktop screenshots were compared with the supplied Sections reference. See the [implementation and verification record](../README.md#implementation-and-verification).
