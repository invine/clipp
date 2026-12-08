# Pair and Show my QR

[Open Devices](index.html) · [Small-screen preview](compact.html) · [Pair dialog](index.html#pair) · [QR dialog](index.html#qr)

The preview renders the shared Clipp Devices component with a sample MacBook Air identity. The design work begins when you press **Pair** or the adjacent **Show my QR** icon. Close either dialog to return to the same toolbar button.

| Entry          | Proposed screen                                                                                                                                                                                                   | Follow-up                                                                                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Pair**       | Use the other device’s code. Camera-equipped devices show **Scan QR code** above the pairing text field in both layouts. Every device supports text entry. Chrome also offers image import and clipboard reading. | Sending a valid sample shows which device must approve. Closing retains an unfinished draft or a pending request.                                                  |
| **Show my QR** | Show this installation’s code, device name and peer ID, with **Copy pairing text** beside the task.                                                                                                               | The other device uses Pair to send a request. An arriving request appears in the existing Trust requests section on Devices. The QR stays open until you close it. |

Previously, Pair opened a method chooser with both sharing and receiving actions, while the QR toolbar shortcut also offered sharing. Giving each existing button its own destination removes a choice from the receiving path and puts instructions beside the code or input. [Existing pairing method screen](screens/current-methods.png) · [Shared toolbar and task entry points](../../packages/ui/src/ClipboardApp.tsx)

**Preview controls** inside the dialogs supply sample text, change the simulated runtime and camera capability, and model remote decisions and storage retry. The sample QR images encode offline preview values. Clipboard copying and Chrome QR image decoding run in the browser. Pairing requests, membership and camera input are simulated. To see an incoming request, open the [original compact request list](compact.html#incoming). Its existing Approve and Reject controls operate on a sample request.

[Desktop Pair](screens/pair.png) · [Desktop QR](screens/qr.png) · [Mobile Pair](screens/phone-pair.png) · [Mobile QR](screens/phone-qr.png) · [Incoming request](screens/compact-incoming.png)

The preview imports the production workspace and styles in [workspace.tsx](workspace.tsx). Proposed dialogs live in [app.js](app.js) and [style.css](style.css). After changing the workspace or dialog logic, run `node mockups/clipp-pairing/build.mjs` from the Clipp repository root to regenerate the standalone browser bundle.

The browser walkthrough checked both toolbar buttons and direct links, keyboard focus on return, draft retention, clipboard copy, QR image decoding, acceptance and rejection. The two entry dialogs were checked at 320, 390, 768 and 1440 px. The visual inspector also measured the Devices page behind each dialog. Its two remaining desktop findings concern the existing empty inventory area and the heights of its two cards.

The dialogs use the shared Clipp narrow-content breakpoint of 1100 CSS pixels. [Compact Pair](compact.html#pair) and [compact QR](compact.html#qr) open a 390-pixel viewport on a wide display. On smaller screens the preview fits the available width.
