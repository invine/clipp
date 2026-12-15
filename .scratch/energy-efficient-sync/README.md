# Energy-efficient sync

**Owning repository:** client (Clipp)

**Canonical feature directory:** client:`.scratch/energy-efficient-sync/`

Clipp owns the [specification](./spec.md), [decision record](./decisions.md), shared networking policy, Android, Electron and Chrome adapters, and runtime verification. The existing relay is a test counterpart. No companion repository changes are planned.

Start with the [measurement plan](./spec.md#energy-and-delivery-evidence). Preserve the pre-change revision for comparison, even if qualification runs happen after implementation. Keep device-specific traces outside Git.

[Verification evidence](./verification.md) records the executed controls and remaining measurements. The [integration review](./review.md) records the two review axes and their dispositions.

## Tickets

| Ticket                                                                                                     | Blocked by     |
| ---------------------------------------------------------------------------------------------------------- | -------------- |
| [01 — Back off failed connections to Active Members](./issues/01-back-off-peer-retries.md)                 | None           |
| [02 — Reduce redundant relay maintenance](./issues/02-reduce-relay-maintenance.md)                         | None           |
| [03 — Let Android sleep between transfers](./issues/03-let-android-sleep.md)                               | None           |
| [04 — Adapt Android networking to device state](./issues/04-adapt-android-networking.md)                   | 01, 02         |
| [05 — Make Electron quiet while idle and responsive on resume](./issues/05-adapt-electron-networking.md)   | 01, 02         |
| [06 — Reduce Chrome background work across worker restarts](./issues/06-adapt-chrome-networking.md)        | 01, 02         |
| [07 — Verify energy savings and delivery on all three runtimes](./issues/07-verify-energy-and-delivery.md) | 03, 04, 05, 06 |
