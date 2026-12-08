# Add relay

**Status:** ready-for-agent

## Problem Statement

When I choose Add relay, I need to know which connection details to enter and what happens to my work if I close the form. The previous editor gave a generic “Relay configuration” heading, a prominent Close button before the title, a multiline field for one URL, and separate Save and Cancel controls. On a phone, those controls competed for the small amount of space available.

## Solution

Open a focused Add relay task from either action in Relays. Use the Clipp header and spacing from Pair, a centered dialog on wide screens, and a full-screen form on compact screens. Show the fields for the selected relay type, place the format hint next to its field, and keep Save and Discard draft together. Closing the task retains the draft. [Visual references](visual-reference.md)

## User Stories

1. As a user viewing Relays, I want the header action to open Add relay so I can configure another relay.
2. As a first-time user, I want the empty-state action to open the same form so I can configure my first relay.
3. As a desktop user, I want to see the Relays workspace behind the dialog so I can recognize where I will return.
4. As a phone or tablet user, I want a full-screen form that fits the usable viewport so I can reach every field and action.
5. As a user configuring authenticated discovery, I want to enter one HTTPS discovery URL so Clipp can use the endpoint supplied by my relay operator.
6. As a user naming a relay, I want the name marked optional so I know I can save with just the required connection details.
7. As a user configuring an explicit relay, I want to enter its Peer ID and one complete multiaddr per line so Clipp can use its dialable addresses.
8. As a user changing relay type, I want the address field to start empty so I cannot inadvertently submit the first type’s endpoint as the second type’s address.
9. As a keyboard user, I want focus to enter the form, stay inside it and return to the originating action when I dismiss it so I can continue from where I started.
10. As an interrupted user, I want to close and reopen my draft with the same type and inputs so I can finish later.
11. As a user abandoning setup, I want an explicit Discard draft action so the next Add starts fresh.
12. As a user correcting a rejected save, I want to see the cause beside my draft so I can correct the supplied details and retry.
13. As a user waiting for a save, I want repeated submissions to produce one mutation so I cannot create a duplicate.
14. As a user recovering from a partial or unconfirmed save, I want Clipp to reconcile with the current configuration so a retry cannot add a second copy.
15. As a user who completes setup, I want the saved relay to appear in the inventory with its observed status so I can see what happened next.

## Implementation Decisions

- Scope the presentation to creating a relay configuration in the shared workspace. Use its existing task dialog, host geometry, draft owner, focus restoration and managed relay mutation adapter.
- Use the usable content width. At 1100 CSS pixels and below, the task fills the usable area. At 1101 and above, center a 478 px dialog. Short hosts scroll vertically inside the task. Compare the exact boundary and field spacing against the [visual guide](visual-reference.md).
- Start with Authenticated discovery selected and blank inputs. Name is optional. The suggested name and URL are placeholders. The discovery field takes one HTTPS URL with the operator’s exact `/v1/relay` path. Keep the existing endpoint validation, including the rules for credentials, query and fragment.
- Unauthenticated Peer ID shows Peer ID and a multiline address field. Each complete dialable address ends in `/p2p/` plus that Peer ID. Switching type clears the endpoint field. Keep the existing normalization and mutation rules.
- The × button and Escape dismiss and retain the draft. Discard draft clears it. Focus begins on Name. Return focus to the invoking action when available. Enter submits from a single-line field. Enter in the multiaddr field inserts a newline.
- While saving, suppress repeat submission and disable discard. Follow the mutation result and retain edits made during an outstanding save. A rejected result retains the input and shows an alert. An unconfirmed result requires reconciliation before retry. Use the refresh action where the host supplies it. If an Add was persisted, follow its assigned key on subsequent edits. A successful configuration write alone does not establish a working connection.

## Testing Decisions

Use the mounted Clipp workspace as the acceptance seam. Open the form from both Relays actions, interact by accessible name, supply controlled adapter results, and observe rendered state, focus and requested mutations. The owner approved this seam and the two-ticket breakdown on 2026-12-08.

- Compare screenshots for both types and the rejected save with the [frozen references](visual-reference.md). Check short-host scroll, long identifiers, visible focus, and the 1100/1101 transition by resizing an open draft.
- Exercise a successful add, a rejected save with correction, repeated submission while pending, dismissal and reopening, explicit discard, and recovery after partial or unconfirmed results. Check the saved inventory and add/edit mutation count and key where relevant.
- Reuse the relay destination scenarios for the two entry points, the managed relay scenarios for controlled outcomes, and the existing relay edit/session tests for late results and key adoption. Keep assertions on user-visible behavior and adapter effects.

## Out of Scope

The Relays inventory layout, existing relay edit and legacy relay-address interfaces, pairing and incoming peer requests, relay authentication, service deployment, and transport selection retain their existing owners. [Relays destination spec](../relay-tab/spec.md) · [Transport decision](../../docs/adr/0012-relay-transport-fallback-and-concurrent-sessions.md)

## Further Notes

The shared implementation and a compact draft regression are already present as working-tree changes. The tickets describe the acceptance and remaining integration work for the next chat. See the [handoff](README.md) for checkout state and prior verification.
