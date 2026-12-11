# 04: Adapt Android networking to device state

**What to build:** Reduce optional network work while the screen is off or the network is unavailable, then restore sharing promptly through the existing service-owned peer engine.

**Blocked by:** 01, 02

**Status:** resolved

- [x] Demonstrate distinct active, quiet and offline behavior with controlled screen, power and network inputs, including when the Activity is gone. Charging does not override offline state or Stop.
- [x] Show fewer optional direct probes and maintenance passes with the screen off, no futile dials while confirmed offline and live receipt over a usable connection when execution permits.
- [x] Restore connectivity while locked, with repeated callbacks and a pending dial. Observe one coordinated recovery, an accurate Trusted Device count and successful live or eligible history delivery without reopening.
- [x] Verify Pause, Stop, Auto Sync off, explicit sharing and foreground-only clipboard capture. Validate this slice independently of whether the CPU actually suspends.

## Comments

Integrated as `32e6956a0fffe2fa9e9532ea4e7fa6341aa54767`. The integration reviewer passed 80 focused tests. The worker RPC fixture exercised starting offline, cancelling a pending dial, true default-route changes, duplicate native callbacks, Trusted Device count, and one stored Historical Clip without clipboard reads or writes. Java unit and instrumentation compilation passed.

On a packaged worker build in the isolated API 31 emulator, the app started its foreground service through the normal opt-in. The same private worker stayed running after Home, screen-off, loss of the default network, and creation of a new default network while the screen remained off. The real-worker smoke had zero paired peers. Delivery and duplicate handling are covered by the separate worker RPC fixture.
