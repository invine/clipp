import React from "react";
import { createRoot } from "react-dom/client";
import { ClipboardWorkspace } from "../../packages/ui/src/ClipboardWorkspace";
import { createUiRuntimeStore } from "../../packages/ui/src/runtimeAdapter";
import { createUiSession } from "../../packages/ui/src/uiSession";
import type { ClipboardAppProps } from "../../packages/ui/src/ClipboardApp";
import "../../packages/ui/src/styles.css";
import "../../packages/ui/src/host.css";
import { installPreview, local, remote } from "./app.js";

const session = createUiSession();
session.update({ destination: "devices" });
const noop = async () => {};
function update(patch: Partial<ClipboardAppProps>) {
  Object.assign(props, patch);
  adapter.publish(props);
}
function decide(accepted: boolean) {
  update({ pending: [], devices: accepted ? [remote] : props.devices });
  return { ok: true as const, admitted: accepted };
}
const props: ClipboardAppProps = {
  session,
  identity: local,
  clips: [],
  devices: [],
  pending: [],
  peers: [],
  pinnedIds: [],
  onDeleteClip: noop,
  onClearAll: noop,
  onSetPinned: noop,
  onShareNow: noop,
  onReuseClip: async () => "complete",
  onAccept: async () => decide(true),
  onReject: async () => decide(false),
  onUnpair: async () => update({ devices: [] }),
  onPairText: async () => ({ ok: false, error: "invalid" }),
  onRequestPairingCode: async () => null,
  onCopyPairingText: async () => ({ status: "unconfirmed" }),
};
const adapter = createUiRuntimeStore(props);
function addSampleRequest() {
  update({
    pending: [
      {
        ...remote,
        requestVersion: "preview",
        issuedAtUnixMs: String(Date.now()),
      },
    ],
  });
}
if (new URLSearchParams(location.search).get("request") === "1")
  addSampleRequest();
createRoot(document.querySelector("#root")!).render(
  <ClipboardWorkspace adapter={adapter} session={session} />
);
// Only the two existing Devices toolbar actions enter the proposed dialogs.
installPreview({
  isMember: () => props.devices.length > 0,
  hasRequest: () => props.pending.length > 0,
  incoming: addSampleRequest,
  waiting: () =>
    update({
      waiting: [
        { targetPeerId: remote.deviceId, expiresAtUnixMs: Date.now() + 600000 },
      ],
    }),
  received: (accepted: boolean) =>
    update({ waiting: [], devices: accepted ? [remote] : props.devices }),
});
