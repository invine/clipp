# Client troubleshooting logs and Login Grant recovery

**Status:** resolved

## Problem Statement

An installation that has already signed in can ask its user to sign in again after sleep, restart, or a failed refresh. The relay may still list active Login Grants. Users cannot tell whether Clipp lost its local credential, a refresh response went missing, or the screen displayed the wrong action. They also lack a single way to share troubleshooting evidence for other Clipp problems after they happen.

## Solution

Give Electron, Chrome and Android a common **Export troubleshooting logs** action in **Settings → Diagnostics**. It produces one readable file from that installation, offline, with useful evidence at the default log level. Keep users connected on their existing Login Grant through recoverable interruptions. Show reconnecting while recovery is possible and preserve enough evidence to explain any sign-in prompt that remains.

## User Stories

1. As a Clipp user, I want to export logs from Settings before configuring a relay, so that I can report any app problem.
2. As an Electron user, I want to save one file with both desktop process and window events, so that I can share a complete timeline.
3. As a Chrome user, I want worker, offscreen and extension UI events in one download, so that I can troubleshoot after Chrome has suspended a component.
4. As an Android user, I want to share one file with WebView and native activity through the system chooser, so that I can choose its recipient.
5. As a user who was offline or restarted Clipp, I want evidence from before the interruption, so that I can report the first occurrence.
6. As a support engineer, I want app version, runtime, component, UTC timestamps and outcomes for all retained log levels, so that I can reconstruct what happened.
7. As a support engineer, I want the actual coverage, rotation and missing-source information, so that gaps in the timeline are visible.
8. As a user, I want useful default diagnostics and the option to increase verbosity for a reproduction, so that troubleshooting can start after I notice a problem.
9. As a user sharing a report, I want my clipboard content, credentials and identifying data kept out of it, so that I control what I disclose.
10. As a user with limited local storage, I want predictable retention, so that logging stays bounded.
11. As a user with several configured relays, I want sign-in incidents distinguished within a report, so that support can follow the affected connection.
12. As a user who has already reconnected or signed in again, I want the events preceding a prompt and the eventual outcome preserved, so that later activity cannot hide the cause.
13. As a returning user, I want an accurate reconnecting status while Clipp loads state or waits for the network or credential store, so that I know when action is actually required.
14. As a signed-in user, I want an interrupted refresh to resume after the client restarts, so that I can use the same active grant without browser sign-in.
15. As a user upgrading Clipp, I want my usable existing grant enrolled during an ordinary refresh, so that the upgrade itself does not interrupt access.
16. As a user interacting with an older client or relay, I want compatible sign-in and refresh behavior, so that a staggered rollout works.
17. As a relay operator, I want recovery to enforce current authorization and replay rules, so that a revoked or expired grant cannot regain access.
18. As a support engineer, I want the report to distinguish local credential loss, a definitive relay refusal, and an unknown exchange outcome, so that I can reproduce and fix the actual cause.

## Implementation Decisions

- Put the export action in general Settings. Electron saves a text file, Chrome downloads it, and Android shares a temporary read-granted file. Users can copy or attach the resulting file. Android reports chooser handoff as such. Support empty reports, cancellation, repeated exports and an unavailable producer.
- Collect Clipp-owned events across shared services, UI, runtime processes and native components. Inventory direct console writers and the existing Android continuity recorder. Give each producer a durable storage owner and avoid duplicate entries when events cross bridges. Export all retained levels regardless of the currently selected log level.
- Validate event names, fields and values before durable storage. Include bounded metadata for actual operations and outcomes. Keep clipboard content, account and device identifiers, credentials, recovery proofs, relay addresses and raw errors out of stored events and exports. Logging and export failures must leave app operations usable.
- Honor the selected verbosity across components. Record first-occurrence failures and their causal events at the default level. Keep up to seven days or 5 MiB of general logs per installation, whichever limit comes first. Bound queues, tolerate interruption and concurrent producers, and report when evidence rotated out or could not be collected.
- Separately retain the latest three sign-in incidents per configured relay for up to 30 days. Bound the size of each incident. Use local opaque references to follow one relay and refresh attempt without exporting endpoint or account identity. Preserve the lead-up, first prompt and eventual outcome across restart, automatic recovery and another sign-in.
- Record the renewal trigger and timing, credential read and durable-write results, exchange outcome, controller retry decision and UI transition. Distinguish a successful exchange from saving its successor. Record what the client observed when the relay's final outcome is unknown.
- Handle state loading, offline periods, delayed timers, safe pre-send failures and temporarily unavailable storage as recoverable when appropriate. Serialize competing refreshes and fence late work after reconfiguration or removal. Present the sign-in action when interactive authorization is needed.
- Use Login Grant Recovery Proof scoped to one grant and interrupted exchange. Settle the wire contract and durable state transitions in the relay protocol slice, including interruption before send, after commit, during client persistence and again during recovery. Apply account policy, revocation and expiry on recovery. Limit recovery to 24 hours after the exchange commits. Encrypt the recovery response to the installation key enrolled on the Login Grant. Preserve the private key in the runtime’s local credential store and keep token request bodies out of proxy logs and tracing. Keep the existing strict replay behavior for an unproven reused credential.
- Negotiate support before relying on recovery. Enroll new grants at sign-in and existing usable grants during ordinary refresh. Tolerate loss of the first enrollment response on supporting peers. Preserve the legacy behavior in both mixed-version combinations. Keep lifetimes, one retained Relay Session per configuration, and Device Identity semantics intact.

## Testing Decisions

1. **Settings export.** Use the normal Settings action and inspect the text file it produces on each platform. Generate events from unrelated app features and multiple processes, restart, and export offline with no relay configured. Exercise ordinary and increased verbosity, cancellation and partial coverage. Seed synthetic sensitive values and verify their absence in storage and export.
2. **Login Grant continuity.** Through the existing client–relay authentication and runtime acceptance flows, commit a rotation, discard its response, recreate the client, and complete an authenticated operation. Use controlled relay state to establish that the same grant was used and no browser sign-in or extra grant occurred. Repeat after successor-write failure and interrupted enrollment or recovery. An account-wide active-grant count cannot establish continuity of one grant.
3. Use existing logger, Settings, credential adapter, Android native continuity, relay transaction and persistence tests for deterministic boundary cases. Exercise the exact retention limits, concurrent writers and refresh requests, temporary storage failures, reset or removal during pending work, revocation, expiry, account restriction, cross-grant proof rejection and legacy peers. Assert observable outcomes rather than call order where either would satisfy the contract.
4. Run routine client checks and the Electron, Chrome and native Android acceptance procedures. Pair relay authorization and persistence checks with controlled interruption fixtures. Preserve a regression case for each confirmed cause of unnecessary sign-in.

## Out of Scope

Remote telemetry collection, automatic submission to support, OS-wide log extraction, cross-installation support correlation and recovery of an expired or revoked grant are outside this feature. A fresh installation or a legacy installation that has permanently lost every usable credential and recovery secret requires interactive authorization. Production deployment is separate from implementation and local qualification.

## Further Notes

Clipp owns the specification, tickets and [decision record](decisions.md). The companion relay owns the recovery contract documented in its accepted ADR 0001. Existing managed relay and native continuity diagnostics supply prior art. A runtime is qualified when its normal entry points produce both requested outcomes.
