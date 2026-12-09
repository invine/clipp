# Integration review

The Standards and Spec reviewers independently examined `00fed68c85765b7ea03654bdb75e79d02add9034...8fe53a4c7f653d2a03f9737547370025ebb8994e`.

## Standards

| Finding                                                                                    | Reviewed code                                                                   |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| A retired dial could retain a newly acquired connection after cancellation.                | `packages/core/network/engine.ts`                                               |
| A replacement offscreen document could join the retired document's initialization promise. | `apps/extension/src/background.ts`                                              |
| Android opt-in copy still claimed Clipp holds a partial wake lock.                         | `packages/ui/src/BackgroundContinuityControls.tsx`                              |
| The timed and cancellable libp2p operation setup repeated the same options in two modules. | `packages/core/network/engine.ts` and `packages/core/network/relayLifecycle.ts` |

Four findings. The highest-priority Standards finding concerned a connection returned to a retired dial.

## Spec

| Finding                                                                                                                                   | Requirement                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| A managed relay could remain ready after its Rendezvous registration expired.                                                             | Revalidate expired state before advertising reachability.                              |
| Chrome could report usable peers while offline or frozen if old sockets lingered.                                                         | Preserve accurate connection status.                                                   |
| Stock DCUtR could start optional direct upgrades during quiet periods. Stock reservation refresh also required a suspension policy check. | Defer optional work while quiet and pause network attempts while offline or suspended. |
| Repeated overlapping discovery subsets could advance known routes repeatedly.                                                             | Equivalent status messages must preserve backoff.                                      |
| Android opt-in copy still described the removed partial wake lock.                                                                        | Remove the service-lifetime partial wake lock.                                         |

Five findings. The highest-priority Spec finding concerned advertised readiness after registration expiry.

## Disposition

Commit `4d174981c01684a900e4f02100363383245ddae0` corrected late-dial cleanup and shared connection ownership, Chrome initialization and offline status, expired registration readiness, repeated discovery route hints, Android opt-in copy, and the shared dial options. The Standards recheck cleared all four findings. Focused verification passed 191 Jest cases and four browser cases.

The Spec recheck found that the installed DCUtR service handles a remote upgrade request through a separate registered stream handler. Commit `9d386cc30d1662b22a6ffa167014f9379b8d1654` applied the activity check to that handler as well. The factory test verified that quiet mode declines the optional stream while preserving its relay connection and that active mode accepts the upgrade. The Spec reviewer cleared the incoming DCUtR finding. Focused verification passed 69 cases.

The installed libp2p Circuit Relay owns reservation refresh and provides no supported way to pause an in-flight renewal. An application-level pause can still coincide with a library renewal attempt. Clipp's own maintenance schedules respect activity and continue to check expiry and repair on return.

The complete Jest run then found that the Chrome acceptance-status fixture omitted the production peer snapshot helper from its VM. Commit `50b1a8653bb01315edd4a84dfa2c480516ad6f12` executes that helper and exercises both available and unavailable network state. Production sources and compiled behavior are identical to `9d386cc30d1662b22a6ffa167014f9379b8d1654`. Eleven focused Chrome cases passed after the fixture correction.
