# 01: Finish and verify the Clip details card from History

**What to build:** Open a Clip from its History row, read its full contents, copy or pin it, use its secondary actions, and return to History. Start with the existing working-tree implementation. Compare it with the frozen desktop and phone views and close any gaps in appearance, behavior or acceptance coverage.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Open a real History row using pointer and keyboard. Show the selected full Clip, source and capture time. Give Close initial focus, contain Tab navigation, and restore History focus and scroll on dismissal.
- [x] Compare the centered card against the [desktop](../references/desktop.jpg) and [phone](../references/phone.jpg) mockups at their native viewport sizes. Check the header, outer gutters, inset, metadata, action order and collapsed disclosure. Keep the phone card floating above History.
- [x] Copy a multiline Clip and verify the adapter receives the correct Clip ID. Pin and unpin it and check both the card and History. Exercise pending and failed actions, their disabled controls and recovery against the same Clip.
- [x] Expand the disclosure. Match the [expanded desktop](../references/desktop-expanded.png) and [expanded phone](../references/phone-expanded.png) layouts. Check the metadata, current-system-clipboard Share Now where supported, and Delete Clip targeting. Verify that Delete affects the selected Clip.
- [x] Check an unavailable Clip and Open History. At a short width and height, inspect a long value in dark mode, scroll to the secondary controls and close the card without horizontal overflow. [Compact dark reference](../references/compact-dark.png)
- [x] Record the candidate’s visual comparisons and mounted-workspace results. Check other tasks that consume any shared dialog styling touched during integration. [Specification](../spec.md) · [Comparison guide](../visual-reference.md)

## Answer

Integrated in `a27fc6e7fb9aaf3d6f827fc2e8b25c90afe69644`. The card opens from a History row, stays centered on desktop and phone, and allows keyboard scrolling through full Clip content. The mounted tests verified Copy, Pin and Unpin, Delete, host-dependent Share Now, unavailable-Clip recovery, and History focus and scroll return. Both review axes approved the candidate.

Seven captures, 48 focused unit tests, and the compact fixture are recorded in `.local/clip-details-card/evidence/01-main/`. The final evidence includes 108 mounted tests and a complete `npm run verify` pass with Electron, Android web, and Chrome production builds.
