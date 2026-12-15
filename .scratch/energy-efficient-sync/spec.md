# Energy-efficient sync on Android, Electron and Chrome

**Status:** needs-info

## Problem Statement

A user reported 4% battery use over four hours. We do not know how much was incremental drain from Clipp. Users leave Clipp running so they can copy on one device and continue on another. An unreachable laptop, a sleeping phone or a working relay route should not cause repeated, unnecessary connection attempts for hours.

## Solution

Let the phone sleep. Keep working connections useful, spend less energy looking for better routes, and retry unreachable devices less often. When the user shares, a device wakes or a network returns, recover promptly and exchange eligible Clipboard History without reopening Clipp. Apply this automatically within existing user preferences on all three clients.

## User Stories

1. As a phone owner, I want the CPU to sleep between transfers so that leaving Background Continuity on costs less overnight.
2. As a phone owner, I want a transfer already in progress to finish safely so that a screen lock does not discard a Clip.
3. As a phone owner, I want Clipp to reconnect when Android allows work again so that I can receive missed Clips before opening the app.
4. As a phone owner, I want screen-off networking to stay quiet even when Android keeps the process running so that I benefit outside deep sleep.
5. As a phone owner, I want Stop and Pause to retain their documented effects so that a wake event respects my preferences.
6. As a phone owner, I want the clipboard read only while the app is resumed and focused so that background recovery stays private.
7. As a laptop user, I want Clipp to respect suspend and lock so that closing the lid does not keep the laptop working.
8. As a tray user, I want local copies captured with the window closed so that energy savings do not cost me Clipboard History.
9. As a desktop user, I want automatic recovery after resume or a network switch so that I can share without opening a window.
10. As a Chrome user, I want an open browser to receive Clips with the popup closed so that I can stay in my current tab.
11. As a Chrome user, I want the background worker to stop when idle so that Clipp does not keep Chrome busy.
12. As a Chrome user, I want a restarted worker to reuse a healthy offscreen connection so that repeated activations do not multiply retries.
13. As a traveler, I want an offline network to pause futile attempts so that my device saves power during a flight.
14. As a user with several Active Members, I want one offline device to back off independently so that others remain reachable.
15. As a user connected through a relay, I want live sharing to continue while direct upgrades become less frequent so that a working route stays useful.
16. As a user returning to a local network, I want Clipp to retry direct routes when conditions change so that I can benefit from a shorter path.
17. As a user with Auto Sync disabled, I want Share Now to remain available for one Clip so that a retry cannot enable general sharing.
18. As a user reconnecting after sleep, I want eligible missed Clips stored once without changing my current clipboard so that I can paste safely.
19. As a user removing a device, I want pending retries discarded so that an old connection cannot restore access.
20. As a maintainer, I want comparable measurements of energy and delivery on each runtime so that I can distinguish savings from broken connectivity.

## Implementation Decisions

### Shared retry policy

- Give each Active Member independent in-memory retry state. Start promptly. After a failed pass through eligible targets, use nominal delays of 5, 15, 30, 60, 300 and 900 seconds, then stay capped. Apply bounded jitter without exceeding the cap. Schedule the next due work instead of waking every 30 seconds to scan sleeping peers.
- Distinguish loss of all reachability from a failed direct upgrade. Keep a usable Relayed Connection, defer optional upgrades while quiet and permit a later direct probe on activity or a changed route. Successful reachability clears failure state for that member. Do not let a healthy relay repeatedly reset a failing direct probe.
- Coalesce concurrent triggers. Explicit sharing, restored connectivity, newly usable relay routes and wake can advance relevant work once. Preserve pending recovery through an in-flight attempt. Repeated equivalent status messages must not defeat backoff. Skip missed ticks after suspension.
- Remove stale work on membership loss, shutdown or Device Identity replacement. Recheck eligibility after asynchronous boundaries. Preserve existing authorization, Clip Sharing Lifetime and Share Now semantics. Never buffer an unauthorized send or replay a user action automatically.

### Relay maintenance

- Separate optional discovery and repair from required registration, authentication, reservation and expiry work. Account for both managed and other configured relays. A scheduled local check need not cause network traffic. Measure both.
- Prefer connection and reservation events. Combine redundant passes, slow optional work when quiet and back off failed repairs. Honor server retry limits, renewal deadlines and transport fallback. Where a safe longer interval is unknown, retain required refresh timing. Revalidate expired state on return before advertising reachability.
- Keep one authenticated Relay Session per Relay Configuration, try eligible alternatives on failure and keep configurations independent. No protocol, credential ownership or default configuration changes.

### Runtime activity and recovery

- Use one shared scheduling policy with runtime-specific signals. Active use favors prompt reachability. Quiet periods defer optional probes. Confirmed offline or suspended periods pause network attempts. A stale offline hint must not strand a client. Recheck on a meaningful event or bounded recovery opportunity when evidence is uncertain. Power source alone cannot override sleep, offline state or user controls.
- Android Background Continuity stays opt-in and best-effort. Remove the service-lifetime partial wake lock. Only hold a bounded lock for demonstrated work that requires it, with a hard timeout and release on every exit, including errors and overlapping work. No periodic wakeups to maintain liveness. Keep service ownership independent of Activity visibility. Let screen-off devices receive when possible and reconcile automatically after suspension. Do not request a battery exemption.
- Electron main owns lifecycle signals and networking even without a renderer. Respect system suspend, resume, lock, idle and available power/network signals. A hidden window alone does not indicate inactivity. Preserve awake clipboard capture, tray behavior and local history with Auto Sync off. Do not inhibit system sleep.
- Chrome keeps networking in the offscreen document and credentials in the Manifest V3 worker. Use available connectivity, activity and lifecycle evidence. Hidden offscreen visibility and a closed popup cannot establish sleep. Allow worker suspension, reuse the existing runtime on restart and recover a lost document on the next supported activation. Avoid keepalive polling and new privileged permissions.
- Reconcile eligible history on reconnection under the existing contract. Preserve live delivery, duplicate suppression, membership restrictions and accurate connection status. A running service or relay alone does not establish a usable Active Member connection.

## Testing Decisions

### Behavior and regression coverage

- Extend existing paired connection, relay lifecycle, rendezvous and managed relay tests. Advance controlled time and observe lookups, dials, registration, renewal, session counts and usable connections through the public interfaces. Avoid assertions about private counters or timer layouts.
- Exercise concurrent offline, healthy direct and relay-only members, flapping connectivity, sleep past expiry, restoration during an outstanding attempt, stale completions after reset and explicit actions during backoff. Verify a quiet hour measurably reduces attempts compared with the current defaults.
- Extend Android service ownership and history tests, Electron runtime and window lifecycle tests, and Chrome runtime recovery, offscreen and Clip exchange tests. Drive lifecycle events through real runtime entry points with controlled platform inputs. Assert delivery and clipboard effects at the receiving device. Include Auto Sync off, Share Now, Stop, revoked membership and restart.
- Run repository verification and existing runtime acceptance for affected paths. Automated timing tests cannot establish battery savings or operating system suspension behavior.

### Energy and delivery evidence

- Compare the pre-change revision and candidate under matched hardware, network, paired peers, power policy, duration and workload. Include stable idle, unreachable peers, active transfers and sleep or network restoration. Repeat noisy runs and record confounders. Keep private evidence outside Git and publish only sanitized aggregate results.
- On Android compare Background Continuity off, current behavior and candidate over matched unplugged eight-hour runs. Record percentage points, charge counter where available, partial wake-lock time, CPU suspend, network work, and first usable connection and Clip receipt after wake. Separate incremental cost from whole-phone drain. Distinguish live delivery from later history repair.
- On Electron compare the app process tree with the window hidden and a paired peer available or offline. On Chrome compare matched clean profiles with the extension disabled, current and updated, including worker suspension. Report CPU time, wakeups where observable, network attempts and bytes, and available energy readings per elapsed hour. Avoid keeping developer tools attached during idle measurements.
- Aim for at most one additional Android battery percentage point per eight hours over the disabled control, live receipt under two seconds on a healthy connection and recovery under ten seconds after execution and connectivity are available. These are evaluation targets. Report actual results, sample counts, variability and misses per runtime. Require evidence of reduced idle work alongside working delivery before claiming savings. Report inconclusive energy results separately.

## Out of Scope

History digests or deltas, changes to relay services or wire protocols, push messaging, a new battery settings screen, background clipboard capture, and guaranteed live delivery during operating system suspension. No permanent wake mechanism on any client.

## Further Notes

The previous OnePlus run measured a six-point whole-phone drop in eight hours. One missed Clip arrived through history about seven seconds after CPU resume. This supports testing automatic recovery but does not isolate Clipp's consumption. The requested work covers power management, adaptive networking and retry backoff only.
