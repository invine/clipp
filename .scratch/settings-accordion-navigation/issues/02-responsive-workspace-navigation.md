# 02: Navigate from the portrait bottom bar and landscape sidebar

**Status:** resolved

**Claim:** settings-navigation-20261211-02, coordinator /root, owner /root/navigation

**What to build:** A phone user can move between History, Devices, Relays and Settings with one tap after scrolling, then rotate and continue the same work in the wide workspace. Keep Clipp's production headers and destination actions.

**Blocked by:** None (can start immediately)

- [x] Small portrait screens have four labeled destinations in a persistent bottom bar. Exactly one destination is current. No drawer or scrim intercepts navigation, and the final content control is reachable above the bar and system insets.
- [x] Rotating the same phone into landscape activates the wide shell with a visible sidebar, including short and sub-desktop-width landscape screens. Rotating back restores the bottom bar. Desktop retains the wide workspace.
- [x] Navigation and rotation preserve destination, current Settings context, current preference value and existing session lifetimes. Resizing never triggers a save. Check a nondefault Settings destination with the current production UI; once both tickets land, repeat with an expanded section and with all sections collapsed.
- [x] Production headers preserve destination titles, branding and available actions, including History search and sharing, connection status, Devices pairing and QR, and Add relay. The portrait header mark does not reopen a drawer.
- [x] Exercise each destination, scrolling, keyboard focus and rotation in the existing shared workspace browser harness. Verify portrait/landscape rotation and system bar insets in the Android host or emulator, and identify the environment used for each result.

## Answer

All four destinations remain available after scrolling. Browser and Android checks exercised the production header actions and confirmed the sidebar in short landscape and the bottom bar in portrait, including with the Android keyboard open. After integration, rotation preserved Dark with Appearance expanded and again with all five sections collapsed. The final Advanced control cleared the system bars with gesture and three-button navigation on Android 15 API 35. See the [implementation and verification record](../README.md#implementation-and-verification).
