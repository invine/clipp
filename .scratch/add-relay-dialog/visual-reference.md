# Add relay visual reference

These images are full-size browser captures of the shared Clipp workspace with a local relay adapter. They are stored beside the spec so that a new chat can use them with the preview server stopped. Sample field values in the explicit phone and error states are user input.

## Authenticated discovery

| Viewport                                                                          | Compare against the capture                                                                                                                                                               |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Desktop · 1440 × 900](references/discovery-desktop.jpg)                          | The 478 px white dialog sits in the center of the dimmed Relays workspace. The Clipp mark and wordmark share a ruled header with the right-aligned ×. Body and actions share a left edge. |
| [Tablet · 768 × 1024](references/discovery-tablet.jpg)                            | The header spans the host. The form is centered with a 640 px maximum body width. The actions follow the last field.                                                                      |
| [Phone · 390 × 844](references/discovery-phone.jpg)                               | Use 18 px body gutters. Title, lead, Name (optional), Type, HTTPS discovery URL, hint and actions stay in reading order. The first field has visible focus.                               |
| [1100 × 800](references/width-1100.png) · [1101 × 800](references/width-1101.png) | Compare the same empty draft on either side of the usable-width breakpoint. The first fills the host. The second floats over Relays.                                                      |

![Authenticated discovery on a phone](references/discovery-phone.jpg)

## Explicit Peer ID and save feedback

| State                                                                 | Compare against the capture                                                                                                                                                                                     |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Explicit · desktop](references/explicit-desktop.png)                 | Selecting Unauthenticated Peer ID reveals one single-line identifier and a multiline address field below Type. The lead, Name and actions keep their visual hierarchy.                                          |
| [Explicit · phone with entered values](references/explicit-phone.png) | Keep the complete-multiaddrs label and Peer ID suffix hint legible. Addresses wrap inside the field. The focused textarea, Save and Discard draft fit within the task.                                          |
| [Rejected discovery URL · phone](references/discovery-rejected.png)   | The invalid value remains visible. Place the runtime alert after the format hint and before the action row, with enough room for the message to wrap. Pending and recovery copy follow actual adapter outcomes. |

![Rejected discovery URL on a phone](references/discovery-rejected.png)

## Measurements and copy

| Element   | Reference                                                                                                                                                                                        |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Surface   | Desktop 12 px corners, 1 px border, subtle shadow and a 32% scrim. Compact presentation fills the usable host with square corners. Respect the active Clipp theme.                               |
| Header    | 22 px Clipp mark, 8 px gap to the wordmark. Keep × at the trailing edge with the host’s minimum hit target. Its accessible name is “Close relay editor”.                                         |
| Body      | 24 px desktop gutters, 18 px compact. Heading 26 px desktop and 24 px compact. Use the Clipp system font and a 15 px muted lead, “Connect devices when a direct connection is unavailable.”      |
| Fields    | Labels 14 px semibold, 6 px above inputs. Grid gap 16 px. Controls at least 42 px high or the larger host target. Multiline input at least 80 px high. Use Clipp field, border and focus colors. |
| Discovery | “Name (optional)”, “Type”, “HTTPS discovery URL”. URL hint reads “Use the /v1/relay URL from your relay operator.”                                                                               |
| Explicit  | “Peer ID”, “Complete multiaddrs, one per line”. Hint reads “Each address must end with /p2p/ followed by the Peer ID above.”                                                                     |
| Actions   | Violet Save first, neutral Discard draft second, 8 px apart. Keep actions in normal flow, including when a hint or alert wraps or the host height shrinks.                                       |
