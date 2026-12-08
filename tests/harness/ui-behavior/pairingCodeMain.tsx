import { Buffer } from "buffer";
import React, { useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { PairingSubmissionResult } from "../../../packages/core/pairing/results";
import {
  createPairingCode,
  type PairingCode,
} from "../../../packages/core/pairing/qrCode";
import {
  decodePairingTarget,
  encodePairingTarget,
} from "../../../packages/core/pairing/v2";
import signedTargetJson from "../../core/pairing/fixtures/signed-qr-target.json?raw";
import type { PayloadCopyResult } from "../../../packages/core/clipboard/payloadCopy";
import { createElectronPairingCamera } from "../../../apps/electron/src/pairingCamera";
import { ExtensionApp } from "../../../apps/extension/src/ExtensionApp";
import { QRScanner } from "../../../apps/extension/src/components/QRScanner";
import { createExtensionPairingCamera } from "../../../apps/extension/src/pairingCamera";
import { ClipboardWorkspace } from "../../../packages/ui/src/ClipboardWorkspace";
import { createUiSession } from "../../../packages/ui/src/uiSession";
import type { ClipboardAppProps } from "../../../packages/ui/src/ClipboardApp";
import { createUiRuntimeStore } from "../../../packages/ui/src/runtimeAdapter";
import type {
  CameraPermissionState,
  PairingScanResult,
} from "../../../packages/ui/src/pairingScan";
import "../../../packages/ui/src/styles.css";
import "../../../packages/ui/src/host.css";
import "./scenario.css";

type Deferred<T> = { resolve(value: T): void };

// The production extension and Android bundles also supply Buffer.
globalThis.Buffer ??= Buffer;
const signedTarget: { targetPeerId: string; signedPeerRecord: string } =
  JSON.parse(signedTargetJson);
const publicPairingTarget = encodePairingTarget({
  targetPeerId: signedTarget.targetPeerId,
  signedPeerRecord: Uint8Array.from(
    Buffer.from(signedTarget.signedPeerRecord, "base64")
  ),
  deviceNameHint: "MacBook Air",
});
const incomingPeer = "12D3KooWGVgpvsG4YReZDibWrpQvVVWxh2njEoR4dvrmHPp3tDex";

const scenario = new URLSearchParams(location.search);
const chromeCamera =
  scenario.get("camera") === "chrome"
    ? createExtensionPairingCamera("page")
    : undefined;
const session = createUiSession();
session.update({ destination: "devices" });
if (scenario.has("camera-handoff")) {
  session.pairing.change("camera handoff draft");
  session.open({
    kind: "pairing",
    origin: "pairing-start",
    cameraRequestId: "transferred-capture",
  });
}
let identityGeneration = 0;
let permission: CameraPermissionState = "unknown";
const permissionListeners = new Set<() => void>();
const search = new URLSearchParams(location.search);
const electronCamera =
  search.get("host") === "electron"
    ? createElectronPairingCamera(
        async () => permission,
        (abort) => {
          window.addEventListener("stop-test-camera", abort);
          return () => window.removeEventListener("stop-test-camera", abort);
        }
      )
    : undefined;
const initialCamera = search.get("camera");
let camera: "available" | "absent" | "unknown" =
  initialCamera === "absent" ? "absent" : "unknown";
const cameraListeners = new Set<() => void>();
const codeResults: Deferred<PairingCode | null>[] = [];
const copyResults: Deferred<PayloadCopyResult>[] = [];
const scanResults: Deferred<PairingScanResult>[] = [];
const pairingResults: Deferred<PairingSubmissionResult>[] = [];
const effectListeners = new Set<() => void>();
let effectVersion = 0;
const codeEffects: number[] = [];
const copyEffects: string[] = [];
const scanEffects: AbortSignal[] = [];
const pairingEffects: string[] = [];
function changed() {
  effectVersion++;
  effectListeners.forEach((listener) => listener());
}
function replaceIdentity() {
  identityGeneration++;
  adapter.publish({
    ...props,
    identity: {
      deviceId: `pairing-code-scenario-${identityGeneration}`,
      deviceName: "Scenario",
    },
  });
}

async function submitPairing(text: string): Promise<PairingSubmissionResult> {
  pairingEffects.push(text);
  changed();
  return await new Promise<PairingSubmissionResult>((resolve) => {
    pairingResults.push({ resolve });
  });
}

const props: ClipboardAppProps = {
  clips: [],
  devices: [],
  pending: [],
  peers: [],
  identity: { deviceId: signedTarget.targetPeerId, deviceName: "MacBook Air" },
  pinnedIds: [],
  session,
  onDeleteClip: async () => {
    throw new Error("unexpected effect");
  },
  onUnpair: async () => {
    throw new Error("unexpected effect");
  },
  onAccept: async () => {
    throw new Error("unexpected effect");
  },
  onReject: async () => {
    throw new Error("unexpected effect");
  },
  onPairText: submitPairing,
  onRequestPairingCode: async () => {
    codeEffects.push(codeEffects.length + 1);
    changed();
    return await new Promise<PairingCode | null>((resolve) => {
      codeResults.push({ resolve });
    });
  },
  onCopyPairingText: async (text) => {
    copyEffects.push(text);
    changed();
    return await new Promise<PayloadCopyResult>((resolve) => {
      copyResults.push({ resolve });
    });
  },
  onScanPairingCode: async ({ signal }) => {
    scanEffects.push(signal);
    changed();
    signal.addEventListener("abort", changed, { once: true });
    return await new Promise<PairingScanResult>((resolve) => {
      scanResults.push({ resolve });
    });
  },
  scanCameraAvailability: chromeCamera?.availability ?? {
    read: async () => camera,
    subscribeChange(listener) {
      cameraListeners.add(listener);
      return () => cameraListeners.delete(listener);
    },
  },
  scanCameraPermission: chromeCamera?.permission ?? {
    settingsHint:
      "Check Camera in Android Settings → Apps → Clipp → Permissions, or paste pairing text.",
    read: async () => permission,
    subscribeReturn(listener) {
      permissionListeners.add(listener);
      return () => permissionListeners.delete(listener);
    },
  },
  onReuseClip: async () => "complete" as const,
  onShareNow: async () => undefined,
  onSetPinned: async () => undefined,
  onClearAll: async () => undefined,
  ...(electronCamera && {
    onScanPairingCode: electronCamera.scan,
    scanCameraAvailability: electronCamera.availability,
    scanCameraPermission: electronCamera.permission,
  }),
};
const adapter = createUiRuntimeStore(props);

function PairingCodeControls() {
  useSyncExternalStore(
    (listener) => {
      effectListeners.add(listener);
      return () => effectListeners.delete(listener);
    },
    () => effectVersion,
    () => 0
  );
  function returnFromPermissionSettings(next: CameraPermissionState) {
    permission = next;
    permissionListeners.forEach((listener) => listener());
  }
  return (
    <aside aria-label="Pairing code scenario controls">
      <h2>Pairing code diagnostics</h2>
      <button type="button" onClick={() => codeResults.shift()?.resolve(null)}>
        Resolve code: failure
      </button>
      <button
        type="button"
        onClick={async () => {
          const request = codeResults.shift();
          if (request)
            request.resolve(await createPairingCode(publicPairingTarget));
        }}
      >
        Resolve code: success
      </button>
      <button
        type="button"
        onClick={() =>
          codeResults
            .shift()
            ?.resolve({ image: null, text: publicPairingTarget })
        }
      >
        Resolve code: text only
      </button>
      <button
        type="button"
        onClick={() => copyResults.shift()?.resolve({ status: "copied" })}
      >
        Resolve copy: confirmed
      </button>
      <button
        type="button"
        onClick={() =>
          adapter.publish({
            ...props,
            pending: [
              {
                deviceId: incomingPeer,
                deviceName: "Phone",
                issuedAtUnixMs: "1700000000000",
                requestVersion: "incoming-while-showing-qr",
              },
            ],
          })
        }
      >
        Receive Trust Request
      </button>
      <button
        type="button"
        onClick={() => copyResults.shift()?.resolve({ status: "rejected" })}
      >
        Resolve copy: rejected
      </button>
      <button
        type="button"
        onClick={() => copyResults.shift()?.resolve({ status: "unconfirmed" })}
      >
        Resolve copy: unconfirmed
      </button>
      <button
        type="button"
        onClick={() => scanResults.shift()?.resolve({ status: "cancelled" })}
      >
        Resolve scan: cancelled
      </button>
      <button
        type="button"
        onClick={() =>
          scanResults
            .shift()
            ?.resolve({ status: "failed", error: "camera_permission_denied" })
        }
      >
        Resolve scan: permission denied
      </button>
      <button
        type="button"
        onClick={() =>
          scanResults
            .shift()
            ?.resolve({ status: "failed", error: "camera_unavailable" })
        }
      >
        Resolve scan: camera failure
      </button>
      <button
        type="button"
        onClick={() =>
          scanResults
            .shift()
            ?.resolve({ status: "failed", error: "camera_busy" })
        }
      >
        Resolve scan: camera busy
      </button>
      <button
        type="button"
        onClick={() =>
          scanResults
            .shift()
            ?.resolve({ status: "scanned", text: " scanned-target " })
        }
      >
        Resolve scan: target
      </button>
      <button
        type="button"
        onClick={() => returnFromPermissionSettings("granted")}
      >
        Return from permission settings: granted
      </button>
      <button
        type="button"
        onClick={() => pairingResults.shift()?.resolve({ ok: true })}
      >
        Resolve Pairing: success
      </button>
      <button
        type="button"
        onClick={() => {
          const target = decodePairingTarget(pairingEffects.at(-1) ?? "");
          pairingResults.shift()?.resolve({
            ok: true,
            submission: {
              targetPeerId: target?.targetPeerId ?? incomingPeer,
              sessionId: "pairing-code-runtime",
              revision: 1,
            },
          });
        }}
      >
        Resolve Pairing: tracked
      </button>
      <button
        type="button"
        onClick={() =>
          pairingResults.shift()?.resolve({ ok: false, error: "invalid" })
        }
      >
        Resolve Pairing: invalid
      </button>
      <button
        type="button"
        onClick={() => {
          camera = "absent";
          cameraListeners.forEach((listener) => listener());
        }}
      >
        Disconnect camera
      </button>
      <button
        type="button"
        onClick={() => {
          camera = "available";
          cameraListeners.forEach((listener) => listener());
        }}
      >
        Connect camera
      </button>
      <button type="button" onClick={replaceIdentity}>
        Replace Device Identity
      </button>
      <output data-testid="code-effects">{codeEffects.length}</output>
      <output data-testid="copy-effects">{JSON.stringify(copyEffects)}</output>
      <output data-testid="scan-effects">{scanEffects.length}</output>
      <output data-testid="scan-aborted">
        {String(scanEffects.at(-1)?.aborted ?? false)}
      </output>
      <output data-testid="pairing-effects">
        {JSON.stringify(pairingEffects)}
      </output>
    </aside>
  );
}

function LateScanControls({
  replaceRuntimeOwner,
}: {
  replaceRuntimeOwner(): void;
}) {
  useSyncExternalStore(
    (listener) => {
      effectListeners.add(listener);
      return () => effectListeners.delete(listener);
    },
    () => effectVersion,
    () => 0
  );
  return (
    <details data-testid="late-scan-controls">
      <summary>Late scan controls</summary>
      <button
        type="button"
        onClick={() =>
          scanResults
            .shift()
            ?.resolve({ status: "scanned", text: "late-target" })
        }
      >
        Resolve late scan after task close
      </button>
      <button type="button" onClick={replaceIdentity}>
        Replace Device Identity
      </button>
      <button type="button" onClick={replaceRuntimeOwner}>
        Replace runtime adapter
      </button>
      <button
        type="button"
        onClick={() =>
          codeResults.shift()?.resolve({
            image: "data:image/png;base64,c2NlbmFyaW8=",
            text: "clipp://obsolete-pairing-target",
          })
        }
      >
        Resolve late QR generation
      </button>
      <button
        type="button"
        onClick={() => copyResults.shift()?.resolve({ status: "copied" })}
      >
        Resolve late QR copy
      </button>
      <output data-testid="late-pairing-effects">
        {JSON.stringify(pairingEffects)}
      </output>
      <output data-testid="late-scan-aborted">
        {String(scanEffects.at(-1)?.aborted ?? false)}
      </output>
    </details>
  );
}

function PairingCodeScenario() {
  const [runtimeAdapter, setRuntimeAdapter] = useState(adapter);
  return (
    <ClipboardWorkspace
      adapter={runtimeAdapter}
      session={session}
      pairingImport={
        scenario.has("imports") ? (
          <QRScanner
            session={session}
            onScan={(text) => session.pairing.submit(submitPairing, text)}
          />
        ) : undefined
      }
      pairingDiagnostics={
        <LateScanControls
          replaceRuntimeOwner={() =>
            setRuntimeAdapter(createUiRuntimeStore(props))
          }
        />
      }
      pairingTaskDiagnostics={
        <details data-testid="pairing-code-controls">
          <summary>Pairing code diagnostics</summary>
          <PairingCodeControls />
        </details>
      }
    />
  );
}

createRoot(document.getElementById("root")!).render(
  scenario.has("extension-handoff") ? (
    <ExtensionApp
      surface="page"
      pairingCameraIntent={{
        identityId: "handoff-fixture",
        draft: "popup handoff text",
      }}
    />
  ) : (
    <PairingCodeScenario />
  )
);
