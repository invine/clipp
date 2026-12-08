# Clip details card

**Status:** resolved

## Problem Statement

Opening a Clip from History used to show a heavily dimmed workspace, a gray content box and mismatched action buttons. Users need to read the full Clip, identify where it came from and act on it in a card that feels familiar at desktop and phone sizes.

## Solution

Open a centered Clip details card over History. Use Clipp’s branded task header, give the Clip content the most space, place source and capture time directly below it, and keep Copy Clip and Pin Clip together. The disclosure keeps less frequent actions and technical information accessible. The [desktop and phone references](visual-reference.md) define the presentation.

## User Stories

1. As a History user, I want to open the selected Clip in context so I can inspect it and return to the same place in the list.
2. As a desktop user, I want a compact centered card so I can still recognize the workspace behind it.
3. As a phone user, I want a floating card with reachable controls so I can use it in portrait and short windows.
4. As a reader, I want complete selectable text, preserved line breaks and readable long links so I can inspect content that the History preview truncates.
5. As a user with several devices, I want to see the source and capture time together so I can distinguish similar Clips.
6. As a keyboard user, I want a named dialog, visible focus, Escape dismissal and return focus so I can operate it from History.
7. As a user reusing content, I want Copy Clip to copy the selected Clip so I can paste the exact content elsewhere.
8. As a user organizing History, I want Pin Clip and Unpin Clip to reflect the saved pin state so I can trust the marker and Pinned filter.
9. As a user investigating a Clip, I want optional metadata and identifiers in an expandable section so I can find details without crowding the reading view.
10. As a user removing a Clip, I want Delete Clip to target the selected item and reflect the actual result so I can see whether deletion succeeded.
11. As a user with Share Now available, I want the existing scope explanation so I know that action sends the current system clipboard.
12. As a user facing a delayed or failed action, I want pending feedback, duplicate-action protection and the appropriate recovery control so I can proceed safely.
13. As a user opening a Clip that has disappeared, I want an unavailable message and an Open History action so I can return to my list.
14. As a dark-theme user, I want readable text, actions and focus indicators so that the card works in the active theme.

## Implementation Decisions

- Open through the existing History content control and its selected Clip ID. Reuse the shared task dialog and existing focus and scroll restoration. Keep the card centered at all sizes, including phones. Follow the [comparison guide](visual-reference.md) for dimensions, spacing, colors and reference states.
- Use the accessible dialog name and heading “Clip details”. Give the × control the accessible name “Close details”. Put initial focus on Close and contain keyboard navigation inside the card. Restore focus to the invoking Clip when available and use the existing fallback if it disappears.
- Render full Clip content in a selectable, wrapping, scrollable region. Use the existing device name or source identity fallback and the displayed capture time. Apply the existing theme and host geometry tokens.
- Keep Copy Clip primary and Pin Clip or Unpin Clip secondary. Reflect the observed pin state in the pressed state, History marker and Pinned filter. Preserve current availability, pending guards, acknowledgement, retry and dismiss behavior for the relevant action.
- Keep the disclosure closed on initial open. Its metadata includes available source and location, type, capture time, pinned state, Clip Sharing Lifetime end, Source Peer ID and Clip ID. Retain Local Clip Deletion and the optional current-system-clipboard Share Now action. If the selected Clip is unavailable, show the existing message and Open History action.

## Testing Decisions

Use the mounted Clipp workspace with controlled runtime results. Enter from a real History row and assert the selected content, accessible controls, adapter effects, resulting History state, focus and scroll. Existing History mutation browser scenarios and Clip details unit tests cover action targeting, capability differences and failures.

Compare the opened card with the frozen light desktop and phone references in both disclosure states. Use a short dark viewport to check wrapping, scrolling, keyboard access and reachable actions. Exercise text, links, a multiline Clip, a long identifier and an unavailable Clip. Check pending, successful and recoverable outcomes using the existing adapter. [Visual references](visual-reference.md)

## Out of Scope

History rows, filters and navigation keep their existing design. Pairing, Add relay, storage, sync, deletion policy and host action contracts remain under their existing specifications. [History screen specification](../history-screen-handoff/spec.md)

## Further Notes

The [implementation record](README.md#implementation) identifies the verified source and evidence. The [original handoff](README.md#original-handoff) records the starting checkout and previous verification. The frozen screenshots take precedence over the earlier History mockup for the opened card’s appearance.
