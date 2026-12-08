# Clip details card implementation and handoff

**Owning repository:** client (Clipp)

**Canonical feature directory:** client:`.scratch/clip-details-card/`

[Specification](spec.md) · [Ticket](issues/01-clip-details.md) · [Decision record](decisions.md)

## Implementation

The ticket is resolved on `codex/clip-details-card-integration`, based directly on `main` at `abe6ca5`. Runtime source `a27fc6e7fb9aaf3d6f827fc2e8b25c90afe69644` passed `npm run verify`, all 108 mounted UI tests, and the compact History fixture. Visual comparisons, checks, and both reviews are under `.local/clip-details-card/evidence/`.

## Original handoff

Open this handoff in the same Clipp checkout. The baseline at preparation was `main` at `abe6ca5`. The opened Clip details card already exists in the uncommitted working diff. A clean checkout of that commit contains the earlier card.

### Starting point for the next chat

Compare the selected Clip’s card with the [desktop, phone and expanded references](visual-reference.md). The full-size images are stored with this handoff and work offline. The History row is the entry point. The requested visual work begins after it opens.

Inspect the shared ClipboardApp, ClipDetails, TaskDialog and stylesheet changes before editing. The workspace also contains the Add relay refactor. Both tasks use the branded dialog styling. Preserve those existing edits and keep Clip details centered on phones.

### Evidence from the working implementation

The earlier run passed project type checks, 8 Clip details unit tests and 37 browser tests across History and Relays. A separate exercise opened a real row, copied multiline content using an isolated test clipboard, toggled pin state, opened the disclosure, checked focus return and deleted the selected Clip at 1440, 768, 390 and 320 px. The 320 × 420 case used dark mode. The final visual inspector reported zero failures and zero warnings. These results describe the working tree at capture time.

To repeat the focused checks, run `npm run test:ui-behavior -- history-mutations.spec.ts relay-destination.spec.ts` and `npm test -- --runInBand tests/ui/clipDetails.test.ts`. The receiving chat should record results against its integration candidate, including unavailable-Clip recovery and host-dependent Share Now behavior. [Project operations](../../docs/agents/operations.md)
