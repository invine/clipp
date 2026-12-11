# 02: Reduce redundant relay maintenance

**What to build:** Maintain a usable relay route with less repeated work when a device is idle or a relay is unavailable. Preserve registration and authenticated access so an incoming Clip can still arrive.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] Compare scheduled checks and actual requests separately for managed and other configured routes. Demonstrate fewer redundant passes during a stable or failed hour using the public relay lifecycle.
- [x] Coalesce overlapping refreshes, back off failed repairs and use reservation or connection events where available. Retain required refreshes unless a safe deadline is established. Honor server retry limits and independent configurations.
- [x] Test registration, token renewal, expiry during sleep and recovery after network return. A stale session must not report usable connectivity. Disabled or removed configurations stay stopped.
- [x] Demonstrate bounded alternative transport attempts, one retained authenticated Relay Session per configuration and a successful transfer after recovery. Preserve empty defaults and existing credential boundaries.

## Comments

Integrated as `f82c2a356590aa8044bace0edd22724c4ea10abb` and `729f61db015ad41eff25a5356338eae2db82dc94`. With an unavailable legacy reservation, controlled requests decreased from 241 to 9 in an hour. Under a five-minute managed registration lease, requests decreased from 121 to 31. The later commit fixes rearming when a timer fires ahead of its wall-clock deadline.

The merger reviewed ADR 0012 and passed 177 focused tests on the initial integration and 19 Relay Lifecycle tests after the timer fix. Client and existing relay fixtures successfully transferred Clips before and after recovery over TCP, WSS, and WebRTC Direct with one retained session per client. Ticket 07 tracks full verification and runtime measurements.
