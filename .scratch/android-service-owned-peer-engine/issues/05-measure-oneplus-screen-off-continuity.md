# 05 — Measure eight-hour screen-off continuity and battery cost

**What to build:** Produce a physical qualification record for the updated OnePlus 7 Pro showing when Clips travel in each direction, how the service recovers during the run, and the observed battery cost.

**Blocked by:** 03 — Send from another app and reconcile Clipboard History while locked, 04 — Recover the relay route and honor user controls.

**Status:** claimed

**Owner:** coordinator (claim `android-peer-engine-05`)

- [ ] Use the same paired Electron counterpart and comparable settings to the pre-update baseline in ticket 01. Record build, Android version, relay transport, power policy, charging state, battery level and observation times without recording Clip contents or device identities.
- [ ] Run the existing eight-hour physical check. Include Home, lock, a quiet unplugged interval and observations during confirmed Doze when available. Probe from Electron after the quiet period and collect phone diagnostics afterward. Identify intervals where idle state could not be verified.
- [ ] Confirm live delivery to the phone and eligible history delivery from the phone. Interrupt and restore network or relay access while locked. For each probe, report success while locked, recovery while still locked, delivery only after reopening, or failure. Record reconnect time and whether the user-visible status matched peer reachability.
- [ ] Compare battery change and elapsed time with the baseline, disclosing differences in workload, power or network conditions. Report the observed limitations and qualification outcome for this OnePlus configuration.
