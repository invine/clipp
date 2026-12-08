# Clip details visual reference

Compare the mounted card opened from History with these captures at their original CSS viewport sizes. The folded views use the same text Clip. The expanded views use a pinned link so the next chat can compare both content types and pin states. The captures use sample Clip values, device names and dates.

## Desktop · 1440 × 900

![Centered desktop Clip details card, with selectable content above Copy Clip and Pin Clip](references/desktop.jpg)

Center a 478 px card over the dimmed History workspace. Keep the navigation and list recognizable through the 32% scrim. Use a 1 px border, 12 px corners and a subtle shadow. In the header, align the 22 px Clipp mark and wordmark on the left and the close control on the right. A divider separates the header from the body. Use 24 px body gutters.

## Phone · 390 × 844

![Phone Clip details card floating over History with side gutters and a visible focus ring on Close](references/phone.jpg)

Keep the card centered with 16 px of space outside each side. At this width it measures 358 px across, with 18 px body gutters. Preserve the visible backdrop on phones. Allow the card to scroll vertically in short hosts. The 320 × 420 dark capture shows where scrolling begins when the disclosure is open. [Compact dark reference](references/compact-dark.png)

## Content and actions

| Compare         | What to look for                                                                                                                                                                                                                                      |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Title           | “Clip details” is the first body heading. Use Clipp’s system font, 26 px desktop and 24 px phone, with a 1.2 line height.                                                                                                                             |
| Clip content    | Start the quiet inset surface 16 px below the heading. Render the full selectable Clip at 16 px with a 1.5 line height. Preserve line breaks, wrap long strings, and allow long content to scroll.                                                    |
| Source and time | Set the source and captured time together below the inset, separated by a middle dot. Use muted 13 px text and an 8 px top gap.                                                                                                                       |
| Primary actions | Copy Clip is the violet primary action. Pin Clip or Unpin Clip is neutral. Left-align them in that order with an 8 px gap, 6 px corners, and a minimum height of 42 px or the host’s larger minimum.                                                  |
| Disclosure      | Place “More Clip actions and information” below the actions and a quiet divider. It starts collapsed. Expanding it reveals the secondary controls and a two-column label/value list. Use the danger color for Delete Clip. Let long identifiers wrap. |

[Expanded desktop · 1440 × 900](references/desktop-expanded.png) · [Expanded phone · 390 × 844](references/phone-expanded.png)

The expanded captures come from a preview without Share Now. Hosts that support it show their existing current-clipboard action and explanation inside the disclosure. Theme, text scale and real content length can change the card’s height. Compare alignment, ordering, legibility and scrolling using the same fixture and viewport before attributing a difference to the implementation.
