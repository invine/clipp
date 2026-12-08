# Pair and Show my QR

**Status:** ready-for-agent

## Problem Statement

When I click **Pair**, I already have a task in mind: use the other device’s code. The current chooser makes me choose between sharing and receiving again. When I click the adjacent QR icon, I want my own code ready to share. On a camera-equipped device I expect to scan immediately, including in a small window. I still need to know where to approve the resulting request and when this device actually recognizes the other one.

## Solution

Give the two existing Devices toolbar buttons distinct destinations. **Pair** opens **Pair another device**, with camera scanning when available and direct text entry on every host. **Show my QR** opens **Your pairing code**, with the local Device Identity and a copy action. Both are full-screen tasks at compact widths and centered dialogs at wide widths. Incoming decisions continue in the existing **Trust requests** section of Devices. The [visual reference](visual-reference.md) is part of the acceptance contract.

## User Stories

1. As the initiating device’s owner, I want Pair to open the receiving form directly, so that I can use a code without another navigation choice.
2. As an owner with a camera, I want **Scan QR code** above the text field on first open, so that I can scan immediately.
3. As an owner without a camera, I want a usable text form with the unavailable method removed, so that I can still pair.
4. As a Chrome user, I want to import a saved QR image or read the clipboard, so that I can use a code sent to me another way.
5. As an owner pasting a target, I want validation beside the editable field, so that I can correct the input.
6. As someone who typed a draft, I want to close and reopen it or explicitly discard it, so that I control what is retained in the current session.
7. As someone whose submission is in flight, I want duplicate submissions suppressed and newer edits preserved, so that an older response cannot erase my work.
8. As someone using a camera, I want camera access requested when I choose Scan, so that I decide when capture starts.
9. As someone who denied permission, I want recovery instructions for my host and access to my draft, so that I can retry or use text.
10. As someone closing or leaving a scanner, I want capture to stop, so that a late frame cannot submit a target.
11. As the target device’s owner, I want the QR icon to show my local code immediately, so that the other device can scan it.
12. As an owner sharing a code, I want to inspect the local Device Name and complete Peer ID, so that I know which identity I am sharing.
13. As someone whose target exceeds QR capacity, I want the complete pairing text, so that the other device can still reach me.
14. As someone copying a target, I want confirmed, failed and uncertain copy outcomes distinguished, so that I know whether to paste or try again.
15. As an initiator, I want the waiting view to name the other device when known and tell me where approval occurs, so that I pick up the right device.
16. As an initiator whose target has accepted, I want to see when local membership storage is still retrying, so that I understand the wait.
17. As an initiator, I want a rejection distinguished from waiting that ended without an observed response, so that I know what is established.
18. As an owner with multiple targets, I want updates bound to the correct Peer ID, so that another request cannot complete my open task.
19. As the recipient of a Trust Request, I want to use the familiar row, full Peer ID, sent time and decisions in Devices, so that I can review it as before.
20. As someone showing a QR, I want it to stay visible when a request arrives, so that arrival alone cannot interrupt my task or approve a peer.
21. As a compact-window user, I want the whole available task surface with reachable controls when the keyboard appears, so that I can finish on a phone, tablet or popup.
22. As a keyboard or assistive-technology user, I want a named task, ordered controls, announced results and focus returned to the opener, so that I can operate both routes independently.

## Implementation Decisions

### Entry and layout

- Use the existing Devices toolbar, shared workspace, UI session, host geometry and accessible task dialog. Preserve its identity, requests and trusted-device sections, actions, navigation and notification entry. Limit styling to these two tasks and their children.
- Open each destination in one activation. Close, Escape and the host Back action unwind the current task once, returning focus to its actual opener. Closing the direct QR route returns to Devices. Closing a scanner returns to Pair, including its draft.
- Use the shared narrow-content boundary of **1100 CSS px inclusive**, measured in usable host content. An open task reflows across the boundary without losing state, focus ownership or pending work. Use the compact profile for narrow desktop windows and extension surfaces as well as phones. Honor runtime theme, keyboard and accessibility settings.

### Receive a Pairing Target

- All text, image, clipboard and live-camera inputs enter the existing validated Pairing Target submission path. Preserve the public payload formats, signature and identity validation, single-flight behavior, editable failures and explicit discard. Submission success means the request was submitted. An uncertain submission offers a check of Devices before retrying.
- Display **Scan QR code** from host capability and camera availability independently of platform name or viewport. Chrome additionally retains image import and clipboard read. Known absence removes scan and its instructions; text entry stays visible. Existing inputs remain reachable while later host integrations are delivered.

### Live camera and permissions

- Reuse the scanner result and cancellation contract. Keep camera acquisition, permission return, surface lifetime and teardown with the owning host. Share capture and decode behavior where the Android implementation is host-neutral. Electron camera work belongs to its trusted renderer/bridge and Chrome capture to an appropriate visible extension surface. Network validation continues in its current owner.
- Distinguish a camera known absent, support unavailable, presence unknown before permission, and user denial. A permission-gated host that can attempt scanning offers the action and resolves uncertainty on activation. Opening Pair never prompts or streams. Refresh availability on a relevant camera or permission change; a late change must preserve text and current work.
- Capture one complete payload per action. Cancel, close, device loss, owner change or Identity Rotation releases camera resources and suppresses stale results. Provide host-appropriate instructions, retry by deliberate user action and a text fallback. Do not translate permission denial into physical absence. No new camera activity in the background.

### Share a Pairing Target

- Show a single static code for this installation, then its local Device Name, expandable full Peer ID and **Copy pairing text**. Keep the complete signed target and four-module white quiet zone. A compressed QR and the equivalent copyable text may use different supported encodings. Preserve generator error/retry, oversized copy-only behavior and copy acknowledgement states.
- Bind generation and copy to the current identity and task lifetime. Pending work cannot show a prior identity’s code or acknowledge a write in a newly opened task. Copying the public target uses existing clipboard semantics. Incoming Trust Requests go through the existing runtime projection and Devices row, including while this task is open.

### Outgoing request outcomes

- Bind the initiating task to its validated target Peer ID. The present immediate success result contains only a success flag. Carry or derive the validated target identity through the existing adapter/submission seam when needed. Do not guess it from the last row, latest response, a display name or arrival order. Prefer Local Device Alias and Device Name where already supported; retain a usable Peer ID when no name is known.
- For that peer, show **Waiting for approval** after submission, **Finishing pairing** on observed acceptance with membership storage retry, and **Device paired** on confirmed active local Device Membership. A verified rejection yields **Request declined**. Waiting that ends without an observed response gets its own honest message. An existing membership remains authoritative if later notices differ. Reconciliation and connectivity are separate.
- Closing a waiting view leaves the submitted request active. Reopening within the owning session reflects the latest authoritative observation. Dismissal of a notice cannot cancel a signed request. Use existing expiry, identity and runtime-owner lifetimes; do not introduce a second persisted pairing workflow.

## Testing Decisions

The approved primary seam is the **mounted ClipboardWorkspace** driven through its real Devices toolbar with controlled runtime observations and deferred effects. Existing Playwright pairing submission, code/scan, navigation-lifetime and Trust Request decision journeys are the prior art. Drive clicks, typing, keyboard/host Back and runtime events; assert visible text, action availability, focus, membership and observable effects. Exercise same-named peers, out-of-order results, owner replacement and double activation where they affect the slice.

For layout, compare the appropriate [frozen PNGs and state descriptions](visual-reference.md) against the mounted workspace. Capture at least the wide and compact reference for each changed route; exercise 1100/1101 and a constrained keyboard/popup for the geometry-sensitive changes. Match the content region while excluding reviewer-only controls and fixture-specific data. Use readable dark-theme and text-scaling checks in addition to the light design reference.

Use real-host checks for what the workspace cannot prove. For each camera bridge, verify the production entry point, permission request/denial, a decoded valid target reaching submission and release on cancellation or host closure. Use packaged Electron, the unpacked Chrome extension including popup and management surface, and the Android app with camera hardware or an emulator exposing a camera. Record which hardware/input was actually used. For QR, retain the existing decode/round-trip and clipboard-result tests. Reuse existing trust/request fixtures for incoming regression; preserve existing verification and runtime acceptance practices.

## Out of Scope

Redesign of Devices, incoming approval/rejection UI, notifications, or trust semantics. Pairing protocol, QR wire-format, relay, Auto Sync and membership-reconciliation changes. Prototype-only controls, sample-device pickers, framing pages, canned QR images and synthetic success or permission buttons are review aids. They do not ship in Clipp.

## Further Notes

The later user corrections govern earlier storyboard iterations. The [decision record](decisions.md) links the accepted requirements and superseded alternatives. The [ticket index](README.md) records the approved sequencing. No deployment of the live client is part of this planning handoff.
