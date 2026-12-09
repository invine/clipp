# 07: Verify energy savings and delivery on all three runtimes

**What to build:** Publish a reproducible comparison showing how much idle work and energy changed, how quickly sharing recovers and which results remain uncertain.

**Blocked by:** 03, 04, 05, 06

**Status:** needs-info

- [ ] Run the [matched comparison](../spec.md#energy-and-delivery-evidence) against the recorded pre-change revision. Identify builds, workloads, peer topology, hardware, network and power settings. Keep sensitive evidence outside Git.
- [ ] Compare unplugged eight-hour Android runs with Background Continuity off, baseline on and candidate on. Report incremental drain, suspend and wake-lock time, locked receipt and recovery. Separate delayed history from live receipt.
- [ ] Compare Electron process-tree and Chrome profile measurements separately, including tray-only and popup-closed operation, absent peers and network restoration. Report work per hour and distinguish power measurements from proxies.
- [ ] Show active delivery, recovery latency, duplicate prevention and clipboard safety alongside savings. Record sample counts, variance, misses against proposed targets and inconclusive results. Do not claim a win from a disconnected or inoperative client.
- [x] Record repository verification and runtime acceptance outcomes with reproducible, sanitized evidence for each runtime. Clearly identify any untested configuration.

## Comments

The [verification record](../verification.md) contains the matched loopback timings, the Electron and Chrome work samples, and the isolated runtime checks. No physical Android device was attached. The unplugged control, baseline, and candidate runs and real-device delivery and recovery measurements remain open. The short desktop CPU trials remain inconclusive.
