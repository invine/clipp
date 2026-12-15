# Settings accordion and responsive workspace navigation

Status: resolved

## Problem Statement

On a phone, choosing a Settings category scrolls the category row out of reach. Switching workspace destinations also requires opening a drawer. Settings should feel like part of Clipp and let people move between preferences and destinations while keeping their place.

## Solution

Use the reviewed Sections layout in the shared workspace. Each category heading opens its own controls. Use the persistent bottom bar on small portrait screens and the wide workspace with its sidebar in phone landscape. Keep Clipp’s existing production destination headers, actions and visual language.

## User Stories

1. As a Clipp user, I want General open on an ordinary first visit so that I can reach common preferences immediately.
2. As a Clipp user, I want to see General, Appearance, Clipboard History, Connections and Advanced in that order so that I can locate a setting by name.
3. As a Clipp user, I want a category heading to open its controls and close the previous section so that I can focus on one group.
4. As a Clipp user, I want to collapse the open section so that I can scan the five headings.
5. As a phone user, I want the accordion headings to be the only Settings category controls so that a second selector does not take up screen space.
6. As a Clipp user, I want to choose System, Light or Dark in Appearance so that I can change the theme in one predictable place.
7. As a device owner, I want Auto Sync, unpinned Clip retention and diagnostic settings to use the device’s actual values so that changes have their usual effect.
8. As a Clipp user, I want sections to show the controls supported on my runtime so that I can still use its connection, troubleshooting and recovery actions.
9. As a Clipp user following an issue or task link, I want the destination section to open and receive focus so that the control I need is visible.
10. As a keyboard or screen-reader user, I want named section controls that announce their expanded state so that I can operate the accordion without touch.
11. As a phone user, I want History, Devices, Relays and Settings directly available at the bottom in portrait so that I can switch destinations with one tap, even after scrolling.
12. As a Clipp user, I want the active destination clearly indicated so that I know where I am after switching views.
13. As a phone user, I want the wide sidebar when I rotate to landscape so that I can use the added horizontal space.
14. As a phone user editing a preference, I want rotation to preserve my destination, expanded or collapsed section and current value so that I can continue where I left off.
15. As a Clipp user, I want the usual destination titles and header actions so that my familiar workflows still work on each screen size.

## Implementation Decisions

- Use the existing shared UI, session navigation and runtime settings authority across Electron, Chrome extension and Android. The deployed preview records the design. Production controls supply values, availability, pending states, save feedback and recovery.
- General opens by default unless an existing navigation target specifies another section. Allow one expanded section or all collapsed. Its heading toggles it with touch, pointer, Enter or Space. Associate each button with its panel. Collapsed controls leave keyboard navigation. Remove the category index, top selector and scroll-to-category navigation.
- General contains Auto Sync, unpinned history retention and diagnostics. Appearance owns the three theme choices, including the selected-state treatment and workspace previews shown in the reference. Clipboard History exposes the retention policy. Both retention controls reflect the same persisted preference, including cleanup or recovery feedback.
- Connections contains applicable background continuity, notifications and access to Relays. Advanced contains applicable sharing lifetime, issues, local history and identity actions. Keep existing confirmation and recovery flows, including those absent from sample data.
- Preserve deep links, including issue recovery, legacy category targets and task return focus. Opening Settings through one of these paths reveals the appropriate panel before targeting a control.
- Keep production headers and their runtime-specific actions. On small portrait screens replace drawer navigation with a persistent, labeled four-destination bottom bar and a single active destination. The header’s Clipp mark retains its visual role without opening an obsolete drawer. Content and the last control remain reachable above the bar and system insets.
- Phone landscape takes the wide workspace and sidebar, including short landscape viewports below the usual desktop width threshold. Desktop keeps its existing sidebar. Use the shared host’s usable bounds and preserve navigation and preference state across presentation changes.

## Testing Decisions

- Exercise the real shared workspace with the existing browser behavior harness and scripted runtime adapter. Assert what a person can see, focus, activate and save. Use the existing preferences-recovery, navigation-lifetimes and host-geometry coverage as prior art.
- Cover the initial section, opening another section, all collapsed, keyboard activation, theme changes only in Appearance, shared retention values and direct entry from a recovery or task route. Confirm representative pending or failed saves still report the real outcome.
- Navigate to all four destinations after scrolling. Rotate the same running session in both directions with a nondefault section and preference selected. Check reachable controls, active navigation and original destination headers. Use 390 × 844, 844 × 390, a short 568 × 320 landscape viewport and a desktop viewport as representative examples.
- Use the existing Android host or emulator to check physical rotation handling and system bar insets. Report browser and Android evidence separately.

## Out of Scope

The review toolbar, layout comparison switch, phone simulator, sample Clips and simulated device actions belong to the prototype. This effort covers shared Settings and workspace navigation. Changes to clipboard capture, trust, relay transport, settings storage contracts and runtime capabilities are outside its scope.

## Further Notes

The final Sections revision incorporates the later requests to place Appearance exclusively in its own section and remove the category selector. Current production headers are the reference for their contents and behavior. [Reviewed Sections layout](https://clipp-settings-layout-review.attentivemarmot.chatgpt.site/#sections/settings/general)
