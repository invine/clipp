# 01: Finish and verify the Clip details card from History

**What to build:** Open a Clip from its History row, read its full contents, copy or pin it, use its secondary actions, and return to History. Start with the existing working-tree implementation. Compare it with the frozen desktop and phone views and close any gaps in appearance, behavior or acceptance coverage.

**Blocked by:** None (can start immediately)

**Status:** claimed

- [ ] Open a real History row using pointer and keyboard. Show the selected full Clip, source and capture time. Give Close initial focus, contain Tab navigation, and restore History focus and scroll on dismissal.
- [ ] Compare the centered card against the [desktop](../references/desktop.jpg) and [phone](../references/phone.jpg) mockups at their native viewport sizes. Check the header, outer gutters, inset, metadata, action order and collapsed disclosure. Keep the phone card floating above History.
- [ ] Copy a multiline Clip and verify the adapter receives the correct Clip ID. Pin and unpin it and check both the card and History. Exercise pending and failed actions, their disabled controls and recovery against the same Clip.
- [ ] Expand the disclosure. Match the [expanded desktop](../references/desktop-expanded.png) and [expanded phone](../references/phone-expanded.png) layouts. Check the metadata, current-system-clipboard Share Now where supported, and Delete Clip targeting. Verify that Delete affects the selected Clip.
- [ ] Check an unavailable Clip and Open History. At a short width and height, inspect a long value in dark mode, scroll to the secondary controls and close the card without horizontal overflow. [Compact dark reference](../references/compact-dark.png)
- [ ] Record the candidate’s visual comparisons and mounted-workspace results. Check other tasks that consume any shared dialog styling touched during integration. [Specification](../spec.md) · [Comparison guide](../visual-reference.md)
