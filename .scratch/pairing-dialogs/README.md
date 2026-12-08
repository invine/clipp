# Pair and Show my QR

**Owning repository:** client (Clipp)
**Canonical feature directory:** client:`.scratch/pairing-dialogs/`

Clipp owns the shared workspace, camera capabilities and Electron, Android and Chrome integrations. Planning baseline is Clipp main at `4cb10e7`. The pairing messages, relay service and incoming Trust Request design already have owners and contracts.

[Specification](spec.md) · [Visual reference and comparison guide](visual-reference.md) · [Decision coverage](decisions.md)

## Implementation order

| Ticket                                                                                       | Blocked by | Demo                                                                                                                         |
| -------------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| [01. Use another device’s Pairing Target](issues/01-receive-pairing-target.md)               | None       | Pair opens the actual submission form. Existing Android scanning and Chrome imports remain reachable.                        |
| [02. Show and copy this device’s Pairing Target](issues/02-share-pairing-target.md)          | None       | QR opens the local code, identity and copy action. Oversized targets have a text-only path.                                  |
| [03. Offer scanning by camera capability on Android](issues/03-android-camera-capability.md) | 01         | A real camera can submit one target. A camera-free host offers text entry.                                                   |
| [04. Scan on Electron](issues/04-electron-camera.md)                                         | 03         | The Electron window can pair using its camera.                                                                               |
| [05. Scan on Chrome](issues/05-chrome-camera.md)                                             | 03         | The extension can capture a code while retaining image and clipboard alternatives.                                           |
| [06. Follow the outgoing request for one peer](issues/06-outgoing-pairing-outcomes.md)       | 01         | The initiating device shows waiting, acceptance with storage retry, rejection and confirmed membership for the correct peer. |

01 and 02 can start immediately. 03 and 06 can proceed independently after 01. 04 and 05 can proceed independently after 03. Each ticket carries its own visual and behavioral acceptance. The owner approved these edges, ticket sizes and test seams on 2026-12-07.
