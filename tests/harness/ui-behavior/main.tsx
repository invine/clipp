import React, { useRef, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { ClipboardWorkspace } from "../../../packages/ui/src/ClipboardWorkspace";
import { createUiSession } from "../../../packages/ui/src/uiSession";
import type { ClipboardAppProps } from "../../../packages/ui/src/ClipboardApp";
import { createScriptedUiRuntimeAdapter } from "../../../packages/ui/src/scriptedUiRuntimeAdapter";
import type { PairingSubmissionResult } from "../../../packages/core/pairing/results";
import type {
  Device,
  PairingOutcome,
  PairingOutcomeSnapshot,
} from "../../../packages/ui/src/types";
import "../../../packages/ui/src/styles.css";
import "../../../packages/ui/src/host.css";
import "./scenario.css";

const session = createUiSession();
session.update({ destination: "devices" });

const unavailable = async (): Promise<never> => {
  throw new Error("Unexpected runtime effect in scripted Pairing scenario");
};
const props: ClipboardAppProps = {
  clips: [],
  devices: [],
  pending: [],
  peers: [],
  identity: { deviceId: "scenario-device", deviceName: "Scenario Device" },
  pinnedIds: [],
  session,
  onDeleteClip: unavailable,
  onUnpair: unavailable,
  onAccept: unavailable,
  onReject: unavailable,
  onPairText: async () => ({ ok: false, error: "outcome_unconfirmed" }),
  onDismissPairingOutcome: async (target) => {
    if (target !== firstPeer) return false;
    publishOutgoing({ revision: 15, waiting: [], outcomes: [] });
    return true;
  },
  onRequestPairingCode: unavailable,
  onCopyPairingText: unavailable,
  onReuseClip: unavailable,
  onShareNow: unavailable,
  onSetPinned: unavailable,
  onClearAll: unavailable,
};
const adapter = createScriptedUiRuntimeAdapter(props);
const firstPeer = "12D3KooWGVgpvsG4YReZDibWrpQvVVWxh2njEoR4dvrmHPp3tDex";
const secondPeer = "12D3KooWMPoirWdaRggouABdceTnMFz2SXT7KbVw9N2mEuqfyzRC";
const pairingSessionId = "outgoing-pairing-runtime";
const pairingState: PairingOutcomeSnapshot = {
  sessionId: pairingSessionId,
  revision: 10,
  waiting: [{ targetPeerId: firstPeer, expiresAtUnixMs: 1_900_000_000_000 }],
  outcomes: [],
  errors: [],
};
const firstPairing = {
  ok: true as const,
  submission: {
    targetPeerId: firstPeer,
    deviceNameHint: "Phone",
    sessionId: pairingSessionId,
    revision: 10,
  },
};

function publishOutgoing(
  state: Partial<PairingOutcomeSnapshot>,
  devices: Device[] = []
) {
  const snapshot = { ...pairingState, ...state };
  adapter.publish({
    ...props,
    devices,
    pairingState: snapshot,
    waiting: snapshot.waiting,
    pairingOutcomes: snapshot.outcomes,
    pairingErrors: snapshot.errors,
  });
}

const otherPhone = { deviceId: secondPeer, deviceName: "Phone" };
const rejection: PairingOutcome = {
  targetPeerId: firstPeer,
  response: "rejected",
  waitingEnded: false,
  recovering: false,
};

function publishConnection(
  mode:
    | "unknown"
    | "offline"
    | "direct"
    | "relayed"
    | "attention"
    | "starting"
    | "waiting"
    | "idle"
) {
  const peer = "scenario-peer";
  const connected = mode === "direct" || mode === "relayed";
  const relay = {
    key: "scenario-relay",
    name: "Scenario relay",
    kind: "managed" as const,
    discoveryUrl: "https://relay.example.test/v1/relay",
  };
  const configured = ["attention", "starting", "waiting"].includes(mode);
  adapter.publish({
    ...props,
    devices: ["offline", "direct", "relayed", "attention"].includes(mode)
      ? [{ deviceId: peer, deviceName: "Scenario Peer" }]
      : [],
    peers: connected || mode === "attention" ? [peer] : [],
    connectionStateKnown: mode !== "unknown",
    peerConnections:
      mode === "direct" || mode === "attention"
        ? [
            {
              peerId: peer,
              path: "direct",
              hasDirect: true,
              hasRelay: false,
              addrs: [],
            },
          ]
        : mode === "relayed"
          ? [
              {
                peerId: peer,
                path: "relay",
                hasDirect: false,
                hasRelay: true,
                addrs: [],
              },
            ]
          : [],
    managedRelayConfigurations: configured ? [relay] : [],
    managedRelayStates:
      mode === "attention"
        ? [
            {
              key: relay.key,
              name: relay.name,
              kind: relay.kind,
              status: "degraded",
              warning: "Relay renewal needs attention",
            },
          ]
        : mode === "waiting"
          ? [
              {
                key: relay.key,
                name: relay.name,
                kind: relay.kind,
                status: "ready",
              },
            ]
          : [],
  });
}

function ScenarioControls() {
  const [navigationResult, setNavigationResult] = useState("none");
  const navigationSequence = useRef(0);
  const effects = useSyncExternalStore(
    adapter.subscribeEffects,
    adapter.getEffects,
    adapter.getEffects
  );
  function settle(result: PairingSubmissionResult) {
    adapter.completeNext(result);
  }
  function reset() {
    session.close();
    session.pairing.discard();
    session.update({ destination: "devices" });
    adapter.clearEffects();
    adapter.publish(props);
    setNavigationResult("none");
  }
  return (
    <aside aria-label="Scenario controls">
      <h1>Pairing submission scenario</h1>
      <button
        type="button"
        onClick={() =>
          settle({ ok: false, error: "transport_policy_rejected" })
        }
      >
        Resolve Pairing: failure
      </button>
      <button
        type="button"
        onClick={() => settle({ ok: false, error: "outcome_unconfirmed" })}
      >
        Resolve Pairing: unconfirmed
      </button>
      <button type="button" onClick={() => settle({ ok: true })}>
        Resolve Pairing: success
      </button>
      <button type="button" onClick={reset}>
        Reset scenario
      </button>
      <fieldset>
        <legend>Publish connection observation</legend>
        <button type="button" onClick={() => publishConnection("unknown")}>
          Unknown
        </button>
        <button type="button" onClick={() => publishConnection("offline")}>
          Offline
        </button>
        <button type="button" onClick={() => publishConnection("direct")}>
          Direct
        </button>
        <button type="button" onClick={() => publishConnection("relayed")}>
          Relayed
        </button>
        <button type="button" onClick={() => publishConnection("attention")}>
          Attention
        </button>
        <button type="button" onClick={() => publishConnection("starting")}>
          Starting
        </button>
        <button type="button" onClick={() => publishConnection("waiting")}>
          Waiting
        </button>
        <button type="button" onClick={() => publishConnection("idle")}>
          Idle
        </button>
      </fieldset>
      <nav aria-label="Scenario catalog">
        <h2>Open a scenario</h2>
        <ul>
          <li>
            <a href="/pairing-code.html">Pairing code and scanning</a>
          </li>
          <li>
            <a href="/clip-actions.html">Clip actions and Share Now</a>
          </li>
          <li>
            <a href="/history-mutations.html">History mutations</a>
          </li>
          <li>
            <a href="/device-management.html">Device naming and revocation</a>
          </li>
          <li>
            <a href="/relay-management.html">Relay management</a>
          </li>
          <li>
            <a href="/settings-recovery.html">Preferences and recovery</a>
          </li>
          <li>
            <a href="/notification-journeys.html">Notifications</a>
          </li>
          <li>
            <a href="/background-continuity.html">Background controls</a>
          </li>
          <li>
            <a href="/identity-reset.html">Identity reset and rotation</a>
          </li>
          <li>
            <a href="/trust-requests.html">Trust Requests</a>
          </li>
        </ul>
      </nav>
      <button
        type="button"
        onClick={() =>
          setNavigationResult(
            session.acceptDestination(
              `scenario-settings-${++navigationSequence.current}`,
              { kind: "settings", category: "general" },
              { ready: true, clipIds: [], requestIds: [] }
            )
          )
        }
      >
        Attempt Settings navigation
      </button>
      <button
        type="button"
        onClick={() =>
          setNavigationResult(
            session.acceptDestination(
              `scenario-notification-${++navigationSequence.current}`,
              { kind: "requests" },
              { ready: true, clipIds: [], requestIds: [] },
              "notification"
            )
          )
        }
      >
        Open Requests notification
      </button>
      <output data-testid="navigation-result">{navigationResult}</output>
      <button
        type="button"
        onClick={() => {
          publishOutgoing({});
          settle(firstPairing);
        }}
      >
        Resolve tracked Pairing
      </button>
      <button
        type="button"
        onClick={() => publishOutgoing({ revision: 11 }, [otherPhone])}
      >
        Other phone admitted
      </button>
      <button
        type="button"
        onClick={() =>
          publishOutgoing(
            {
              revision: 12,
              waiting: [],
              outcomes: [
                { ...rejection, response: "accepted", recovering: true },
              ],
            },
            [otherPhone]
          )
        }
      >
        Target accepted with storage retry
      </button>
      <button
        type="button"
        onClick={() =>
          publishOutgoing(
            { revision: 13, waiting: [], outcomes: [rejection] },
            [
              otherPhone,
              {
                deviceId: firstPeer,
                deviceName: "Phone",
                localAlias: "Travel phone",
              },
            ]
          )
        }
      >
        Target membership confirmed
      </button>
      <button
        type="button"
        onClick={() =>
          publishOutgoing({ revision: 9, waiting: [], outcomes: [rejection] })
        }
      >
        Earlier rejection observation
      </button>
      <button
        type="button"
        onClick={() =>
          publishOutgoing({ revision: 14, waiting: [], outcomes: [rejection] })
        }
      >
        Target declined
      </button>
      <button
        type="button"
        onClick={() => {
          const revision = 20;
          publishOutgoing({
            revision,
            waiting: [{ ...pairingState.waiting[0], targetPeerId: secondPeer }],
            outcomes: [rejection],
          });
          settle({
            ok: true,
            submission: {
              targetPeerId: secondPeer,
              sessionId: pairingSessionId,
              revision,
            },
          });
        }}
      >
        Resolve second tracked Pairing
      </button>
      <button
        type="button"
        onClick={() =>
          publishOutgoing({
            revision: 21,
            waiting: [],
            outcomes: [
              rejection,
              {
                ...rejection,
                targetPeerId: secondPeer,
                response: null,
                waitingEnded: true,
              },
            ],
          })
        }
      >
        Target wait expired
      </button>
      <button
        type="button"
        onClick={() =>
          adapter.publish({
            ...props,
            identity: { deviceId: "rotated-device", deviceName: "New device" },
          })
        }
      >
        Rotate Device Identity
      </button>
      <h2>Requested Pairing effects</h2>
      <output data-testid="pairing-effects" aria-live="polite">
        {JSON.stringify(effects)}
      </output>
    </aside>
  );
}

createRoot(document.getElementById("root")!).render(
  <ClipboardWorkspace
    adapter={adapter}
    session={session}
    pairingDiagnostics={<ScenarioControls />}
  />
);
