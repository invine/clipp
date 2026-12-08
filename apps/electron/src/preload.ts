import type {
  TroubleshootingEvent,
  TroubleshootingExportResult,
} from "../../../packages/core/runtime/troubleshootingLogs.js";
import type {
  SettingsSnapshot,
  SettingsWriteResult,
} from "../../../packages/core/runtime/settingsAuthority.js";
import type { AutoSyncActionResult } from "../../../packages/core/runtime/autoSyncAction.js";
import type {
  RelayMutation,
  RelayMutationResult,
} from "../../../packages/core/network/relayMutations.js";
import type { RelayActionResult } from "../../../packages/core/network/relayActions.js";
import {
  confirmPayloadCopy,
  type PayloadCopyResult,
} from "../../../packages/core/clipboard/payloadCopy.js";
import type {
  PairingApprovalResult,
  PairingSubmissionResult,
} from "../../../packages/core/pairing/results";
import { contextBridge, ipcRenderer } from "electron";
import type { CameraPermissionState } from "../../../packages/ui/src/pairingScan.js";
import type {
  Clip,
  Device,
  Identity,
  PairingCode,
  PairingError,
  PairingOutcomeSnapshot,
  PairingWaiting,
  PeerConnectionInfo,
  PendingRequest,
  RelayConnectionInfo,
  ClipboardHistoryError,
  HistoryPolicyError,
} from "../../../packages/ui/src/types.js";
import type { IdentityRotationNoticeReason } from "../../../packages/ui/src/identityRotationNotice.js";
import type {
  RelayConfiguration,
  RelayState,
} from "../../../packages/core/network/managedRelays.js";
import type {
  IdentityResetResult,
  IdentityResetState,
} from "../../../packages/core/trust/manualIdentityReset.js";

type AppState = {
  clips: Clip[];
  devices: Device[];
  pending: PendingRequest[];
  waiting: PairingWaiting[];
  pairingErrors: PairingError[];
  pairingState?: PairingOutcomeSnapshot;
  peers: string[];
  connectionStateKnown?: boolean;
  peerConnections?: PeerConnectionInfo[];
  relayConnections?: RelayConnectionInfo[];
  identity: Identity | null;
  relayAddresses: string[];
  managedRelayConfigurations?: RelayConfiguration[];
  managedRelayStates?: RelayState[];
  pinnedIds?: string[];
  historyUnavailable?: boolean;
  historyRefreshError?: boolean;
  localRetentionMs?: number;
  autoSync?: boolean;
  clipboardHistoryError?: ClipboardHistoryError | null;
  historyPolicyError?: HistoryPolicyError | null;
  identityRotationRecovery?: boolean;
  identityRotationNotice?: IdentityRotationNoticeReason | null;
  identityResetState?: IdentityResetState;
};

const api = {
  getNotificationAvailability: (): Promise<
    import("../../../packages/core/runtime/notifications").RuntimeNotificationAvailability
  > => ipcRenderer.invoke("clipp:notification-availability"),
  onNotificationAvailabilityChanged: (listener: () => void) => {
    const handler = () => listener();
    ipcRenderer.on("clipp:notification-availability-changed", handler);
    return () =>
      ipcRenderer.removeListener(
        "clipp:notification-availability-changed",
        handler
      );
  },
  getPairingCameraPermission: (): Promise<CameraPermissionState> =>
    ipcRenderer.invoke("clipp:pairing-camera-permission"),
  onPairingCameraStopped: (listener: () => void) => {
    const handler = () => listener();
    ipcRenderer.on("clipp:pairing-camera-stopped", handler);
    return () =>
      ipcRenderer.removeListener("clipp:pairing-camera-stopped", handler);
  },
  getApprovalEntries: (): Promise<
    import("../../../packages/core/runtime/contract").RuntimeApprovalSelection[]
  > => ipcRenderer.invoke("clipp:approval-entries"),
  acknowledgeApprovalEntry: (id: string): Promise<void> =>
    ipcRenderer.invoke("clipp:acknowledge-approval-entry", id),
  onApprovalEntriesChanged: (listener: () => void) => {
    const handler = () => listener();
    ipcRenderer.on("clipp:approval-entries-changed", handler);
    return () =>
      ipcRenderer.removeListener("clipp:approval-entries-changed", handler);
  },
  setTaskInputReady: (owner: string, ready: boolean): Promise<void> =>
    ipcRenderer.invoke("clipp:task-input-ready", { owner, ready }),
  onTaskActivation: (listener: () => void) => {
    const handler = () => listener();
    ipcRenderer.on("clipp:task-activation", handler);
    return () => ipcRenderer.removeListener("clipp:task-activation", handler);
  },
  getSettings: () =>
    ipcRenderer.invoke("clipp:get-settings") as Promise<{
      ok: true;
      snapshot: SettingsSnapshot;
    }>,
  setTheme: (theme: unknown) =>
    ipcRenderer.invoke(
      "clipp:set-theme",
      theme
    ) as Promise<SettingsWriteResult>,
  onSettingsUpdate: (listener: (snapshot: SettingsSnapshot) => void) => {
    const handler = (_event: unknown, snapshot: SettingsSnapshot) =>
      listener(snapshot);
    ipcRenderer.on("clipp:settings-update", handler);
    return () => ipcRenderer.removeListener("clipp:settings-update", handler);
  },
  getRuntimeAuthority: () =>
    ipcRenderer.invoke("clipp:get-runtime-authority") as Promise<string>,
  getState: () => ipcRenderer.invoke("clipp:get-state") as Promise<AppState>,
  identityReset: {
    begin: (request: { operationId: string; reviewedPeerId: string }) =>
      ipcRenderer.invoke("clipp:identity-reset", {
        action: "begin",
        ...request,
      }) as Promise<IdentityResetResult>,
    reconcile: () =>
      ipcRenderer.invoke("clipp:identity-reset", {
        action: "reconcile",
      }) as Promise<IdentityResetState>,
    resume: (request: { operationId: string }) =>
      ipcRenderer.invoke("clipp:identity-reset", {
        action: "resume",
        ...request,
      }) as Promise<IdentityResetResult>,
    dismiss: (receiptId: string) =>
      ipcRenderer.invoke("clipp:identity-reset", {
        action: "dismiss",
        receiptId,
      }) as Promise<IdentityResetState>,
    copyFormerPeerId: (receiptId: string) =>
      ipcRenderer.invoke("clipp:identity-reset", {
        action: "copyFormerPeerId",
        receiptId,
      }) as Promise<PayloadCopyResult>,
  },
  getIdentity: () =>
    ipcRenderer.invoke("clipp:get-identity") as Promise<Identity | null>,
  getInitializationError: () =>
    ipcRenderer.invoke("clipp:get-initialization-error") as Promise<{
      code: string;
    } | null>,
  retryIdentityInitialization: () =>
    ipcRenderer.invoke("clipp:retry-identity-initialization") as Promise<void>,
  deleteClip: (id: string) => ipcRenderer.invoke("clipp:delete-clip", id),
  reuseClip: (id: string) => ipcRenderer.invoke("clipp:reuse-clip", id),
  shareNow: () => ipcRenderer.invoke("clipp:share-now"),
  clearHistory: () => ipcRenderer.invoke("clipp:clear-history"),
  unpairDevice: (id: string) => ipcRenderer.invoke("clipp:unpair-device", id),
  renameDevice: (id: string, name: string) =>
    ipcRenderer.invoke("clipp:rename-device", { id, name }),
  acceptRequest: (device: PendingRequest) =>
    ipcRenderer.invoke("clipp:respond-trust", {
      accept: true,
      device,
    }) as Promise<PairingApprovalResult>,
  rejectRequest: (device: PendingRequest) =>
    ipcRenderer.invoke("clipp:respond-trust", {
      accept: false,
      device,
    }) as Promise<PairingApprovalResult>,
  pairFromText: (txt: string) =>
    ipcRenderer.invoke(
      "clipp:pair-text",
      txt
    ) as Promise<PairingSubmissionResult>,
  dismissPairingOutcome: (
    targetPeerId: string,
    expected: { sessionId: string; revision: number }
  ) =>
    ipcRenderer.invoke("clipp:dismiss-pairing-outcome", {
      targetPeerId,
      expected,
    }) as Promise<boolean>,
  copyPairingText: (text: string): Promise<PayloadCopyResult> =>
    confirmPayloadCopy(() =>
      ipcRenderer.invoke("clipp:copy-pairing-text", text)
    ),
  openQrWindow: () =>
    ipcRenderer.invoke("clipp:open-qr-window") as Promise<PairingCode>,
  setPinned: (id: string, pinned: boolean) =>
    ipcRenderer.invoke("clipp:set-pin", { id, pinned }),
  dismissClipboardHistoryError: () =>
    ipcRenderer.invoke("clipp:dismiss-clipboard-history-error"),
  retryHistoryCleanup: () => ipcRenderer.invoke("clipp:retry-history-cleanup"),
  acknowledgeIdentityRotationNotice: () =>
    ipcRenderer.invoke("clipp:acknowledge-identity-rotation-notice"),
  renameIdentity: (name: string, expectedDeviceId: string) =>
    ipcRenderer.invoke("clipp:rename-identity", { name, expectedDeviceId }),
  refreshManagedRelays: (): Promise<RelayConfiguration[]> =>
    ipcRenderer.invoke("clipp:refresh-managed-relays"),
  mutateManagedRelay: (mutation: RelayMutation): Promise<RelayMutationResult> =>
    ipcRenderer.invoke(
      "clipp:mutate-managed-relay",
      mutation
    ) as Promise<RelayMutationResult>,
  managedRelaySignInActionRendered: (key: string, endpoint: string) =>
    ipcRenderer.invoke(
      "clipp:managed-relay-sign-in-action-rendered",
      key,
      endpoint
    ) as Promise<void>,
  managedRelayLogin: (key: string): Promise<RelayActionResult> =>
    ipcRenderer.invoke(
      "clipp:managed-relay-login",
      key
    ) as Promise<RelayActionResult>,
  managedRelayAccount: (key: string): Promise<RelayActionResult> =>
    ipcRenderer.invoke(
      "clipp:managed-relay-account",
      key
    ) as Promise<RelayActionResult>,
  managedRelayRetry: (key: string): Promise<RelayActionResult> =>
    ipcRenderer.invoke(
      "clipp:managed-relay-retry",
      key
    ) as Promise<RelayActionResult>,
  setSettings: (patch: unknown): Promise<SettingsWriteResult> =>
    ipcRenderer.invoke("clipp:set-settings", patch),
  setSharingLifetime: (value: number): Promise<SettingsWriteResult> =>
    ipcRenderer.invoke("clipp:set-sharing-lifetime", value),
  setLocalRetention: (retentionMs: number) =>
    ipcRenderer.invoke("clipp:set-local-retention", retentionMs),
  refreshAutoSync: (): Promise<boolean> =>
    ipcRenderer.invoke("clipp:refresh-auto-sync"),
  setAutoSync: (enabled: boolean): Promise<AutoSyncActionResult> =>
    ipcRenderer.invoke("clipp:set-auto-sync", enabled),
  onUpdate: (cb: (state: AppState) => void) => {
    const listener = (_event: any, state: AppState) => cb(state);
    ipcRenderer.on("clipp:update", listener);
    return () => ipcRenderer.removeListener("clipp:update", listener);
  },
  recordTroubleshootingEvents: (
    events: readonly TroubleshootingEvent[],
    dropped = 0
  ): Promise<boolean> =>
    ipcRenderer.invoke("clipp:troubleshooting-events", events, dropped),
  exportTroubleshootingLogs: (
    rendererAvailable: boolean
  ): Promise<TroubleshootingExportResult> =>
    ipcRenderer.invoke("clipp:export-troubleshooting-logs", rendererAvailable),
};

export type ClippPreloadApi = typeof api;

contextBridge.exposeInMainWorld("clipp", api);

declare global {
  interface Window {
    clipp: ClippPreloadApi;
  }
}
