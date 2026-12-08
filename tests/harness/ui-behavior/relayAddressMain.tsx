import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ClipboardApp } from "../../../packages/ui/src/ClipboardApp";
import { parseUiDestination } from "../../../packages/ui/src/uiDestination";
import { createUiSession } from "../../../packages/ui/src/uiSession";
import type { RelayActionResult } from "../../../packages/core/network/relayActions";
import type { RelayConfiguration } from "../../../packages/core/network/managedRelays";
import {
  applyRelayMutation,
  type RelayMutation,
  type RelayMutationResult,
} from "../../../packages/core/network/relayMutations";
import type { ClipboardAppProps } from "../../../packages/ui/src/ClipboardApp";
import "../../../packages/ui/src/styles.css";
import "../../../packages/ui/src/host.css";

let resolveLogin: ((result: RelayActionResult) => void) | undefined;
const managed = new URLSearchParams(location.search).has("managed");
const summary = new URLSearchParams(location.search).has("summary");
const emptyManaged = new URLSearchParams(location.search).has("empty");
const longIdentity = new URLSearchParams(location.search).has("long");
const controlled = new URLSearchParams(location.search).has("controlled");
let resolveSave: ((value?: string[]) => void) | undefined;
let rejectSave: ((reason: Error) => void) | undefined;
const session = createUiSession();
session.update({ destination: "relays" });
const props: ClipboardAppProps = {
  clips: [],
  devices: [],
  pending: [],
  peers: [],
  identity: { deviceId: "relay-owner-a", deviceName: "Test" },
  pinnedIds: [],
  session,
  onDeleteClip: () => {},
  onUnpair: () => {},
  onAccept: async () => ({ ok: true, admitted: true }),
  onReject: async () => ({ ok: true, admitted: false }),
  onPairText: async () => ({ ok: false, error: "invalid" }),
  onRequestPairingCode: async () => null,
  onCopyPairingText: async () => ({ status: "copied" }),
  onReuseClip: () => "complete",
  onSetPinned: () => {},
  onClearAll: () => {},
  relayAddresses: [],
  onSetRelayAddresses: async () =>
    new Promise((resolve, reject) => {
      resolveSave = resolve;
      rejectSave = reject;
    }),
};
const mutationOutcomes = [
  ["applied", "Complete relay mutation"],
  ["partial", "Persist partial relay mutation"],
  ["partial-held", "Persist relay mutation and hold the response"],
  ["applied-held", "Persist successful relay mutation and hold the response"],
  ["unconfirmed-saved", "Persist unconfirmed relay mutation"],
  ["unconfirmed-absent", "Fail to confirm unwritten relay mutation"],
] as const;
type MutationOutcome = (typeof mutationOutcomes)[number][0];

function Scenario() {
  const [owner, setOwner] = useState<object>({});
  const [changed, setChanged] = useState(false);
  const [effects, setEffects] = useState<string[]>([]);
  const [saved, setSaved] = useState<RelayConfiguration[]>([]);
  const persisted = useRef<RelayConfiguration[]>([]);
  const [heldMutation, setHeldMutation] = useState<(() => void) | null>(null);
  const [settleRefresh, setSettleRefresh] = useState<
    ((success: boolean) => void) | null
  >(null);
  const [mutations, setMutations] = useState<RelayMutation[]>([]);
  const [settle, setSettle] = useState<
    ((outcome: MutationOutcome) => void) | null
  >(null);

  function requestMutation(mutation: RelayMutation) {
    setMutations((previous) => [...previous, mutation]);
    return new Promise<RelayMutationResult>((resolve) => {
      setSettle(() => (outcome: MutationOutcome) => {
        setSettle(null);
        try {
          const configurations = applyRelayMutation(
            persisted.current,
            mutation
          );
          if (outcome !== "unconfirmed-absent")
            persisted.current = configurations;
          if (
            outcome === "unconfirmed-saved" ||
            outcome === "unconfirmed-absent"
          ) {
            resolve({
              status: "unconfirmed",
              configurations: saved,
              configurationApplied: false,
              credentialsRemoved: [],
              error: "The relay write could not be confirmed.",
            });
            return;
          }
          setSaved(configurations);
          const applied = outcome === "applied" || outcome === "applied-held";
          const finish = () =>
            resolve({
              status: applied ? "applied" : "partial",
              configurations,
              ...(!applied ? { error: "Relay setup timed out." } : {}),
              configurationApplied: true,
              credentialsRemoved: [],
            });
          if (outcome === "partial-held" || outcome === "applied-held")
            setHeldMutation(() => finish);
          else finish();
        } catch (error) {
          resolve({
            status: "rejected",
            configurations: saved,
            configurationApplied: false,
            credentialsRemoved: [],
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });
    });
  }
  function requestRefresh() {
    return new Promise<RelayConfiguration[]>((resolve, reject) => {
      setSettleRefresh(() => (success: boolean) => {
        setSettleRefresh(null);
        if (success) {
          setSaved(persisted.current);
          resolve(persisted.current);
        } else reject(new Error("Relay refresh failed."));
      });
    });
  }
  return (
    <>
      <div className="ui-scenario-controls" data-task-scenario-controls>
        <button
          onClick={() =>
            session.acceptDestination(
              "notification",
              { kind: "requests" },
              { ready: true, clipIds: [], requestIds: [] },
              "notification"
            )
          }
        >
          Open Requests notification
        </button>
        <button
          onClick={() =>
            resolveLogin?.({
              status: "unconfirmed",
              error: "Login could not be confirmed",
            })
          }
        >
          Reject relay login
        </button>
        <output data-testid="relay-workspace-effects">
          {effects.join(",")}
        </output>
        {controlled && (
          <>
            <output data-testid="relay-mutations">
              {JSON.stringify(mutations)}
            </output>
            {mutationOutcomes.map(([outcome, label]) => (
              <button
                key={outcome}
                onClick={() => settle?.(outcome)}
                disabled={!settle}
              >
                {label}
              </button>
            ))}
            <button
              onClick={() => {
                persisted.current = [
                  ...persisted.current,
                  {
                    key: "observed",
                    name: "Observed relay",
                    kind: "managed",
                    discoveryUrl: "https://observed.example/v1/relay",
                  },
                ];
                setSaved(persisted.current);
              }}
            >
              Observe a newly configured relay
            </button>
            <button disabled={!heldMutation} onClick={() => heldMutation?.()}>
              Deliver held relay mutation response
            </button>
            <button
              disabled={!settleRefresh}
              onClick={() => setSaved(persisted.current)}
            >
              Publish refreshed relay inventory
            </button>
            <button
              onClick={() => settleRefresh?.(false)}
              disabled={!settleRefresh}
            >
              Fail relay refresh
            </button>
            <button
              onClick={() => settleRefresh?.(true)}
              disabled={!settleRefresh}
            >
              Complete relay refresh
            </button>
          </>
        )}
        <button onClick={() => setOwner({})}>Replace runtime owner</button>
        <button onClick={() => setChanged(true)}>
          Update relay observations
        </button>
        <button
          onClick={() => {
            const destination = parseUiDestination({
              kind: "settings",
              category: "relays",
            });
            if (destination)
              session.acceptDestination("legacy-relays", destination, {
                ready: true,
                clipIds: [],
                requestIds: [],
              });
          }}
        >
          Open legacy relay handoff
        </button>
        <button onClick={() => resolveSave?.()}>Resolve old save</button>
        <button onClick={() => rejectSave?.(new Error("old failure"))}>
          Reject old save
        </button>
      </div>
      <ClipboardApp
        {...props}
        runtimeOwner={owner}
        {...(!managed && summary
          ? {
              relayAddresses: [
                "/dns4/a/tcp/1",
                "/dns4/b/tcp/2",
                "/dns4/c/tcp/3",
              ],
              relayConnections: [
                {
                  address: "/dns4/a/tcp/1",
                  addrs: [],
                  peerId: "a",
                  status: "connected" as const,
                },
                {
                  address: "/dns4/b/tcp/2",
                  addrs: [],
                  peerId: "b",
                  status: changed
                    ? ("connected" as const)
                    : ("disconnected" as const),
                },
              ],
            }
          : {})}
        {...(managed
          ? {
              managedRelayConfigurations: [
                ...saved,
                ...(summary
                  ? ["b", "c", "d"].map((key) => ({
                      key,
                      name: `Relay ${key}`,
                      kind: "managed" as const,
                      discoveryUrl: `https://${key}.example/relay`,
                    }))
                  : []),
                ...(emptyManaged
                  ? []
                  : [
                      {
                        key: "relay-a",
                        name: longIdentity
                          ? "Long relay name identifying the correct office and device across a narrow screen"
                          : "Relay A",
                        kind: "managed" as const,
                        discoveryUrl: longIdentity
                          ? "https://long-relay-identity.example.com/very/long/path/that/must/remain/visible/to/the/user/for/identification"
                          : "https://relay.example/v1/relay",
                      },
                    ]),
              ],
              managedRelayStates: [
                ...saved.map(({ key, name, kind }) => ({
                  key,
                  name,
                  kind,
                  status: "connecting" as const,
                })),
                ...(summary
                  ? [
                      {
                        key: "b",
                        name: "Relay b",
                        kind: "managed" as const,
                        status: "ready" as const,
                      },
                      {
                        key: "c",
                        name: "Relay c",
                        kind: "managed" as const,
                        status: changed
                          ? ("ready" as const)
                          : ("connecting" as const),
                      },
                    ]
                  : []),
                {
                  key: "relay-a",
                  name: "Relay A",
                  kind: "managed" as const,
                  status: "login_needed" as const,
                },
              ],
              onMutateManagedRelay: controlled
                ? requestMutation
                : async () => ({
                    status: "rejected" as const,
                    configurations: [],
                    configurationApplied: false,
                    credentialsRemoved: [],
                    error: "Rejected",
                  }),
              onRefreshManagedRelays: controlled ? requestRefresh : undefined,
              onManagedRelayAccount: async (key: string) => {
                setEffects((previous) => [...previous, `account:${key}`]);
                return { status: "portal-opened" as const };
              },
              onManagedRelayLogin: async () =>
                new Promise<RelayActionResult>((resolve) => {
                  resolveLogin = resolve;
                }),
            }
          : {})}
      />
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Scenario />);
