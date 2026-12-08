# 01: Add an authenticated-discovery relay

**What to build:** From the Relays header or the empty-state action, open a responsive Add relay form, enter the operator’s HTTPS discovery URL and save a relay. Finish the existing working-tree implementation against the visual and interaction criteria below.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] From each entry point, the task opens with Authenticated discovery selected, empty fields and focus on Name (optional). The original action receives focus on dismissal when it is still present.
- [x] Match the branded header, title, lead, field order, format hint and action row in the [desktop](../references/discovery-desktop.jpg), [tablet](../references/discovery-tablet.jpg) and [phone](../references/discovery-phone.jpg) references. Resize an open draft across [1100 px](../references/width-1100.png) and [1101 px](../references/width-1101.png). Preserve its values and keep actions reachable in a short host.
- [x] Save with the name empty or supplied. Enter from the URL field submits one add mutation. When the adapter confirms success, the task closes and the saved relay appears in the inventory. Placeholder values never become configuration.
- [x] While a save is pending, repeated clicks or Enter produce no second mutation. Discard is unavailable. A rejected save keeps the raw input and shows the actionable adapter feedback before Save. Correct the URL and retry. [Rejected state](../references/discovery-rejected.png)
- [x] Verify Close and Escape retain the draft when reopened, and Discard draft starts the next Add with blank fields. Exercise keyboard focus inside the dialog and on return.
- [x] Verify these cases through the mounted workspace with controlled results. Run the relevant relay UI and session regressions. Keep established Relays inventory, existing-relay edit and legacy address behavior covered. [Spec](../spec.md) · [Visual comparison guide](../visual-reference.md)

## Answer

Integrated in `0db79796dd8a952cb0ca94113c21bb2cf500c083`. Both Add relay entry points open the shared discovery form. Mounted checks verified default fields, focus and draft lifetime, the width boundary, single-flight save and rejection recovery. The scoped review found no blockers. The 33 browser tests, 46 relay session tests and visual comparison are recorded in `.local/add-relay-dialog/evidence/01/`. The optional workspace fixture now launches from Relays, as verified in `be61e3da8f8c075685d7a5ee1a05e91c0565bc59`.
