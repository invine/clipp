# Add relay implementation and handoff

**Owning repository:** client (Clipp)

**Canonical feature directory:** client:`.scratch/add-relay-dialog/`

## Implementation

Both tickets are resolved on `codex/add-relay-dialog-integration`. Runtime source `df5f03a960d8cd888d52dd748b2d7ae195cdc72d` passed lint, all type checks, 1,797 Jest tests, 115 mounted UI tests, the candidate and delivery fixtures, and the Electron, Android web, and Chrome builds. Delivery passed an isolated retry after a shared fixture lock. Reviews, screenshots, and logs are preserved locally in `.local/add-relay-dialog/evidence/`.

## Original handoff

Start in the same Clipp working checkout as the December 8 refactor. At handoff, the checkout is on `main` at `abe6ca5`. The Add relay implementation is an **uncommitted working-tree change**. A new worktree at that commit alone will open the older editor. The spec, tickets and images are in this checkout’s local tracker.

### Start here

1. Read the [spec](spec.md) and open the [visual comparison guide](visual-reference.md). The eight screenshots are local files and work with the temporary site offline.
2. Inspect the working diff before coding. The implementation touches the shared ManagedRelaySettings, TaskDialog, ClipboardApp and styles. Updated Chrome management, workspace navigation and relay destination checks accompany it.
3. Compare through the mounted Clipp workspace and finish each ticket from the current implementation. Capture missing acceptance evidence or fix discrepancies before resolving a ticket. The relay service has no deliverable in this handoff.

### Implementation order

| Ticket                                                                                                        | Blocked by | Demo                                                                                                              |
| ------------------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------- |
| [01 · Add an authenticated-discovery relay](issues/01-authenticated-discovery.md)                             | None       | Open from either Relays action, save a valid URL, correct a rejection, close and resume, or discard the draft.    |
| [02 · Add an explicit Peer ID relay and recover an interrupted save](issues/02-explicit-peer-and-recovery.md) | 01         | Save multiple addresses for one Peer ID and reconcile a partial or unconfirmed result without adding a duplicate. |

### Evidence already recorded

On the December 8 working tree, project type checks, 31 relay browser tests, and 46 relay edit/session unit tests passed. A separate local browser exercise checked successful discovery save, invalid URL, explicit draft retention, focus return and discard at 320, 390, 768, 1100, 1101 and 1440 px. The production-build visual inspector reported zero failures and one desktop whitespace warning behind the modal. The explicit configuration’s successful save with two addresses and partial/unconfirmed recovery in the redesigned mounted workspace remain acceptance items for ticket 02.

For a repeatable starting point, run `npm run test:ui-behavior -- relay-destination.spec.ts relay-management.spec.ts relay-address-owner.spec.ts` and `npm test -- --runInBand tests/ui/relayEditSession.test.ts tests/ui/uiSession.test.ts`. Prior results cover shared UI and session behavior. For code commits, follow the repository’s normal `npm run check` requirement. [Project operations](../../docs/agents/operations.md) · [Decision coverage](decisions.md)
