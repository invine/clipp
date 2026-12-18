import { createElectronNotifications } from "./notifications";
import { createElectronTaskActivation } from "./hostTaskActivation.js";
import {
  iconBasePath,
  pickTrayIcon as chooseTrayIcon,
  trayIconCandidates,
} from "./trayIcon.js";
import { cleanupNativeWebRtc } from "./nativeWebrtcCleanup.js";
import { observeElectronNetworkActivity } from "./networkActivity.js";
import {
  canAttemptNetwork,
  type NetworkActivity,
} from "../../../packages/core/network/networkActivity.js";
import {
  createRelaySignInIncidents,
  composeRelaySignInReport,
} from "../../../packages/core/network/relaySignInIncidents.js";
import { startElectronTroubleshootingLogs } from "./troubleshootingLogs.js";
import { createElectronClipboardService as composeElectronClipboard } from "./clipboardFactory.js";
import { createLocalRetentionPreference } from "../../../packages/core/runtime/localRetentionPreference.js";
import { DEFAULT_CLIP_SHARING_LIFETIME_MS } from "../../../packages/core/models/Clip.js";
import { createSettingsHandler } from "../../../packages/core/runtime/settingsAuthority.js";
import { normalizeThemePreference } from "../../../packages/core/runtime/themePreference.js";
import { performAutoSyncSettingsAction } from "../../../packages/core/runtime/autoSyncAction.js";
import {
  createRelayMutationOwner,
  type RelayMutation,
} from "../../../packages/core/network/relayMutations.js";
import { performRelayAction } from "../../../packages/core/network/relayActions.js";
import { copyPayloadText } from "../../../packages/core/clipboard/payloadCopy.js";
import { privateKeyFromProtobuf } from "@libp2p/crypto/keys";
import { multiaddr } from "@multiformats/multiaddr";
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerMonitor,
  safeStorage,
  shell,
  systemPreferences,
  Tray,
  type WebContents,
} from "electron";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createPairingCode } from "../../../packages/core/pairing/qrCode.js";
import { encodePairingTarget } from "../../../packages/core/pairing/v2.js";
import { createPairingRuntimeSessions } from "../../../packages/core/pairing/runtimeCoordinator.js";
import { createPairingRejectionCleanup } from "../../../packages/core/pairing/rejectionCleanup.js";
import {
  importPairingTargetAndRequest,
  preflightPairingTarget,
} from "../../../packages/core/pairing/target.js";
import {
  PAIRING_PROTOCOL,
  verifyPairingTrustRequestSignature,
} from "../../../packages/core/pairing/protocol.js";
import {
  createMembershipPeerRecordBridge,
  createMembershipReconciler,
} from "../../../packages/core/membership/reconciliation.js";
import {
  createKVPendingTrustRequestStore,
  createPendingTrustRequestCoordinator,
} from "../../../packages/core/pairing/pending.js";
import "./libp2pGlobals.js";
import {
  openDatabase,
  createSQLiteIdentityRotationCoordinator,
  SQLiteHistoryBackend,
  SQLiteKVStore,
} from "./storage.js";
// TODO: why normalizeClipboardContent is used in the app? it should be localized in clipboard service
// import { normalizeClipboardContent } from "../../../packages/core/clipboard/normalize.js";
import {
  createElectronRuntimeAdapter,
  createAutoSyncPreference,
  createRuntimeApprovalEntries,
  createRuntimeIdentityManager,
  createIdentityBoundWorkFence,
  retireIdentityRuntime,
  createRuntimeIdentityRotationLifecycle,
  createRuntimeNetworkProxy,
  createRuntimeOrchestrator,
  RUNTIME_CAPABILITIES,
  startIdentityBoundRuntimeServices,
  stopIdentityBoundRuntimeServices,
  systemRuntimeClock,
  type RuntimeClipboardHistoryError,
} from "../../../packages/core/runtime/index.js";
import {
  MemoryHistoryStore,
  RETENTION_MS,
  startHistoryRetentionCleanup,
  type HistoryRetentionCleanup,
} from "../../../packages/core/history/store.js";
import { createHistoryStateReader } from "../../../packages/core/history/state.js";
import {
  createLibp2pMessagingTransport,
  type Libp2pMessagingOptions,
} from "../../../packages/core/network/engine.js";
import {
  ManagedRelayController,
  loadManagedRelayConfigurations,
} from "../../../packages/core/network/managedRelays.js";
import {
  electronRelayAcceptance,
  acceptanceTransportAllows,
} from "./relayAcceptance.js";
import { createElectronManagedRelayAuth } from "./managedRelayAuth.js";
import { createElectronManagedRelayAdapter } from "./managedRelayAdapter.js";
import {
  activeMemberReconnectPeers,
  createPairedPeerConnectionManager,
} from "../../../packages/core/network/pairedConnections.js";
import { createKVSignedPeerRecordPersistence } from "../../../packages/core/network/peerRecords.js";
import { createClipboardSyncManager } from "../../../packages/core/sync/clipboardSync.js";
import { createClipExchangeRuntime } from "../../../packages/core/sync/clipExchangeRuntime.js";
import { reuseRetainedClip } from "../../../packages/core/clipboard/explicitActions.js";
import * as log from "../../../packages/core/logger.js";
import {
  deviceIdToPeerIdObject,
  peerIdFromPrivateKeyBase64,
} from "../../../packages/core/network/peerId.js";
import {
  createKVIdentityRepository,
  toPublicDeviceIdentity,
  IDENTITY_KEY,
} from "../../../packages/core/trust/index.js";

const __dirnameFallback =
  typeof __dirname !== "undefined" ? (__dirname as string) : "";
const isDev = !app.isPackaged;
const preloadPath = path.join(__dirnameFallback, "preload.js");

function showAndFocusWindow(window: BrowserWindow) {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

let runtime: ReturnType<typeof composeElectronRuntime> | undefined;

export type ElectronStartupTransportOptions = Readonly<
  Pick<
    Libp2pMessagingOptions,
    | "nativeListenInterface"
    | "enableWebSocketListener"
    | "enableMdns"
    | "enableTcp"
    | "enableWebRTCDirect"
    | "enableDCUtR"
  >
>;

/** The first caller owns this process's immutable startup transport choice. */
export function startElectronRuntime(
  options: ElectronStartupTransportOptions = {}
) {
  return (runtime ??= composeElectronRuntime(
    Object.freeze({
      nativeListenInterface: options.nativeListenInterface,
      enableWebSocketListener: options.enableWebSocketListener,
      enableMdns: options.enableMdns,
      enableTcp: options.enableTcp ?? true,
      enableWebRTCDirect: options.enableWebRTCDirect ?? true,
      enableDCUtR: options.enableDCUtR ?? true,
    })
  ));
}

async function composeElectronRuntime(
  startupTransport: ElectronStartupTransportOptions
) {
  const acceptance = electronRelayAcceptance(
    process.env,
    app.getPath("userData"),
    app.getPath("appData")
  );
  if (acceptance) {
    if (app.isPackaged)
      throw new Error("acceptance_requires_development_build");
    app.setPath("userData", acceptance.profile);
  }
  // Electron scopes ownership to userData. Select the final profile before
  // granting any process access to its logs, credentials, or database.
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    throw new Error("electron_profile_already_owned");
  }
  app.on("second-instance", () => {
    // A duplicate can arrive while the first owner is still composing.
    void runtime?.then((owner) => owner.activate()).catch(() => undefined);
  });
  const troubleshooting = startElectronTroubleshootingLogs(
    async (report) =>
      (await composeRelaySignInReport(report, relayIncidents)).text
  );
  let quitting = false;
  let publishRuntimeState: (() => Promise<void>) | undefined;
  let appliedLogLevel: log.LogLevel = "info";
  const launchLogLevel = process.env.CLIPP_LOG_LEVEL;
  if (
    launchLogLevel === "debug" ||
    launchLogLevel === "info" ||
    launchLogLevel === "warn" ||
    launchLogLevel === "error"
  )
    log.setConsoleLogLevel(launchLogLevel);
  log.setLogLevel(appliedLogLevel);
  const dbPath = path.join(app.getPath("userData"), "clipp.sqlite");
  const db = openDatabase(dbPath);
  const identityWork = createIdentityBoundWorkFence();
  const approvalEntries = createRuntimeApprovalEntries();
  const electronNotifications = createElectronNotifications(
    Notification,
    identityWork
  );
  const notificationStatus = electronNotifications.status;
  const handleRuntime: typeof ipcMain.handle = (channel, listener) => {
    ipcMain.handle(channel, (event, ...args) =>
      identityWork.run(() => listener(event, ...args))
    );
  };
  const resetStorage = new SQLiteKVStore(db);
  const relayIncidents = createRelaySignInIncidents({
    read: () => resetStorage.get("relay-sign-in-incidents-v1"),
    write: (snapshot) =>
      resetStorage.set("relay-sign-in-incidents-v1", snapshot),
  });
  const kvStore = identityWork.protect(resetStorage);
  const identityRepo = createKVIdentityRepository({
    storage: resetStorage,
    key: IDENTITY_KEY,
  });
  let stopIdentityBoundServicesForRotation: () => Promise<void> = async () =>
    undefined;
  let prepareIdentityRotationCleanup: () => Promise<{
    rollback(): Promise<void>;
  }> = async () => ({ rollback: async () => undefined });
  const identityRotation = createSQLiteIdentityRotationCoordinator({
    repository: identityRepo,
    storage: resetStorage,
    db,
    identityKey: IDENTITY_KEY,
    lifecycle: {
      acquireFence: identityWork.acquireFence,
      quiesce: () =>
        retireIdentityRuntime({
          stop: () => stopIdentityBoundServicesForRotation(),
          drain: () => identityWork.quiesce(),
          finalStop: async () => {
            await stopIdentityBoundServicesForRotation();
            electronNotifications.closeAll();
            approvalEntries.clear();
          },
        }),
    },
    shutdown: () => stopIdentityBoundServicesForRotation(),
    runtimeCleanup: { prepare: () => prepareIdentityRotationCleanup() },
  });
  let identityRotationRecovery = false;
  let publishIdentityRecovery: () => void | Promise<void> = () => undefined;
  let startLocalIdentityRecovery: () => void = () => undefined;
  const identityRotationLifecycle = createRuntimeIdentityRotationLifecycle({
    rotation: identityRotation,
    workFence: identityWork,
    loadIdentity: () => identitySvc.get(),
    restart: () => {
      app.relaunch();
      app.exit(0);
    },
    startLocalRecovery: () => startLocalIdentityRecovery(),
    publishState: () => publishIdentityRecovery(),
    onRecoveryChanged: (recovering) => {
      identityRotationRecovery = recovering;
    },
  });
  let stopped: Promise<void> | undefined;
  const identityReset = {
    begin: async (
      request: Parameters<typeof identityRotation.beginIdentityReset>[0]
    ) => {
      if (stopped) throw new Error("identity_runtime_stopped");
      return identityRotation.beginIdentityReset(request);
    },
    reconcile: async () => {
      const state = await identityRotation.reconcileIdentityReset();
      startupResetState = state;
      await emitState();
      return state;
    },
    resume: async (
      request: Parameters<typeof identityRotation.resumeIdentityReset>[0]
    ) => {
      if (stopped) throw new Error("identity_runtime_stopped");
      return identityRotation.resumeIdentityReset(request);
    },
    dismiss: async (request: { receiptId: string }) => {
      if (stopped) throw new Error("identity_runtime_stopped");
      const state =
        await identityRotation.dismissIdentityResetReminder(request);
      startupResetState = state;
      await emitState();
      return state;
    },
  };
  let startupResetState = await identityRotation.reconcileIdentityReset();
  identityRotation.onStatusChanged((status) => {
    if (status.kind === "manual-reset") {
      startupResetState = status.state;
      void emitState();
    }
  });
  if (startupResetState.phase !== "idle") await identityWork.acquireFence();
  let managedConfigurations = await loadManagedRelayConfigurations({
    readNewModel: () => resetStorage.get("managedRelayConfigurations"),
    writeNewModel: (values) =>
      resetStorage.set("managedRelayConfigurations", values),
  });
  relayIncidents.setConfigurations(managedConfigurations);
  const managedAuth = createElectronManagedRelayAuth({
    storage: {
      get: async (key) => (await kvStore.get<string>(key)) ?? null,
      set: (key, value) => kvStore.set(key, value),
      delete: (key) => kvStore.remove(key),
    },
    protection: safeStorage,
    isOnline: () => net?.isOnline() ?? true,
    openExternal: (url) => shell.openExternal(url),
  });
  const initialTheme = normalizeThemePreference(
    await resetStorage.get("theme")
  );
  nativeTheme.themeSource = initialTheme;
  const windowBackground = () =>
    nativeTheme.shouldUseDarkColors ? "#14141b" : "#faf9fc";
  nativeTheme.on("updated", () => {
    for (const window of BrowserWindow.getAllWindows())
      window.setBackgroundColor(windowBackground());
  });
  // Bootstrap the preference before the settings publisher exists. All later
  // writes, including the dedicated toggle, go through settingsHandler.
  const autoSyncPreference = createAutoSyncPreference({
    storage: resetStorage,
  });
  const signedPeerRecordPersistence = createKVSignedPeerRecordPersistence({
    storage: kvStore,
  });
  let localRetentionMs = RETENTION_MS;
  const historyBackend = new SQLiteHistoryBackend(db);
  const history = identityWork.protect(new MemoryHistoryStore(historyBackend));
  let publishRetention: (() => Promise<void>) | undefined;
  const retentionPreference = createLocalRetentionPreference({
    storage: kvStore,
    history,
    publish: async (state) => {
      localRetentionMs = state.value;
      await publishRetention?.();
    },
  });
  let sharingLifetimeMs = DEFAULT_CLIP_SHARING_LIFETIME_MS;
  let autoSync = await autoSyncPreference.load();
  // Initial settings load precedes the live sync manager; later generic settings
  // reconciliation must update that same manager, including its public state.
  let applyLiveAutoSync: ((enabled: boolean) => void) | undefined;
  const settingsHandler = createSettingsHandler({
    storage: kvStore,
    retention: retentionPreference,
    applyAutoSync: (enabled) => {
      autoSync = enabled;
      applyLiveAutoSync?.(enabled);
    },
    applyLogLevel: (level) => {
      if (level === appliedLogLevel) return;
      appliedLogLevel = level;
      log.setLogLevel(level);
      log.info("Log level changed", { logLevel: level });
    },
    applySharingLifetime: (value) => {
      sharingLifetimeMs = value;
    },
    applyTheme: (theme) => {
      nativeTheme.themeSource = theme;
    },
    publish: async (snapshot) => {
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send("clipp:settings-update", snapshot);
    },
  });
  if (!identityWork.isFenced()) await settingsHandler.read();
  log.info("Clipp Electron bootstrap", { logLevel: appliedLogLevel });
  handleRuntime("clipp:set-settings", (_event, patch: unknown) =>
    settingsHandler.write(patch)
  );
  handleRuntime("clipp:set-sharing-lifetime", (_event, value: unknown) =>
    settingsHandler.write({ sharingLifetimeMs: value })
  );
  ipcMain.handle("clipp:get-settings", async () => ({
    ok: true,
    snapshot: await settingsHandler.read(),
  }));
  handleRuntime("clipp:set-theme", async (_event, theme: unknown) =>
    settingsHandler.write({ theme })
  );

  let clipboardHistoryError: RuntimeClipboardHistoryError | null = null;
  let historyPolicyError: "history_cleanup_failed" | null = null;
  let historyRetentionCleanup: HistoryRetentionCleanup | null = null;
  const identitySvc = createRuntimeIdentityManager({
    repo: identityRepo,
    workFence: identityWork,
    capabilities: RUNTIME_CAPABILITIES.electron,
  });
  // Managed relay configuration starts empty on first adoption. The legacy
  // address preference is deliberately not imported into the new model.
  let relayAddresses: string[] = [];
  let localIdentity;
  try {
    const startup = await identityRotationLifecycle.initialize();
    if (startup.localServicesEnabled === false)
      throw new Error("manual_identity_reset_recovery");
    localIdentity = await identitySvc.get();
  } catch (error) {
    const rotation = await identityRotation
      .recoverOrRotate()
      .catch(() => undefined);
    if (rotation?.rotated) {
      app.relaunch();
      app.exit(0);
      throw new Error("identity_rotated_restart_required");
    }
    (log as any).error?.("Device identity initialization failed", {
      error: (error as Error).message,
    });
    await app.whenReady();
    const recoverySessionId = globalThis.crypto.randomUUID();
    ipcMain.handle("clipp:get-runtime-authority", () => recoverySessionId);

    ipcMain.handle("clipp:get-state", async () => {
      throw error;
    });
    ipcMain.handle("clipp:get-initialization-error", async () => ({
      code: "identity_initialization_failed",
    }));
    ipcMain.handle("clipp:retry-identity-initialization", async () => {
      if (rotation?.recovery) await identityRotation.recoverOrRotate();
      else await identitySvc.retryInitialization();
      app.relaunch();
      app.exit(0);
    });
    const window = new BrowserWindow({
      backgroundColor: windowBackground(),
      width: 1080,
      height: 760,
      webPreferences: { preload: preloadPath, contextIsolation: true },
    });
    await window.loadFile(
      path.join(__dirnameFallback, "renderer", "index.html")
    );
    const ready = Promise.reject(error);
    // Recovery still owns reset controls; readiness must retain its original failure.
    void ready.catch(() => undefined);
    return {
      ready,
      activate: () => showAndFocusWindow(window),
      identityReset,
      publicState: async () => {
        throw error;
      },
      stop: () =>
        (stopped ??= (async () => {
          await identityWork.acquireFence();
          try {
            await identityRotation.reconcileIdentityReset();
          } finally {
            // An admitted rejection may have released the provisional fence.
            await identityWork.acquireFence();
            await identityWork.quiesce();
            db.close();
          }
        })()),
    };
  }
  (log as any).info?.("Loaded identity", {
    deviceId: localIdentity.deviceId,
    hasPrivateKey:
      !!localIdentity.privateKey && localIdentity.privateKey.length > 20,
    hasPublicKey:
      !!localIdentity.publicKey && localIdentity.publicKey.length > 20,
    multiaddrs: localIdentity.multiaddrs,
  });
  const peerId =
    localIdentity.privateKey && typeof localIdentity.privateKey === "string"
      ? // TODO: why it's using asnc funct?
        await peerIdFromPrivateKeyBase64(localIdentity.privateKey)
      : // TODO: why it's using asnc funct?
        await deviceIdToPeerIdObject(localIdentity.deviceId);
  const privateKey =
    localIdentity.privateKey && typeof localIdentity.privateKey === "string"
      ? // TODO: why it's using asnc funct?
        await privateKeyFromProtobuf(
          Buffer.from(localIdentity.privateKey, "base64")
        )
      : undefined;

  const relayOnly = acceptance
    ? {
        isRelayPeer: (remotePeerId: string, address: string) =>
          acceptanceTransportAllows(acceptance.transport, address) &&
          managedController
            .states()
            .some((state) => state.peerId === remotePeerId),
      }
    : undefined;
  let transport = createLibp2pMessagingTransport({
    schedulePeerDiscovery: true,
    peerId,
    privateKey,
    relayAddresses,
    relayOnly,
    ...startupTransport,
    signedPeerRecordPersistence,
    isPeerKnown: async (remotePeerId) =>
      (await identitySvc.membershipStatus(remotePeerId)) === "active",
    isPeerRevoked: async (remotePeerId) =>
      (await identitySvc.membershipStatus(remotePeerId)) === "revoked",
  });
  let managedHost: ReturnType<typeof transport.managedRelayHost> | null = null;
  const managedController = new ManagedRelayController(
    createElectronManagedRelayAdapter({
      auth: managedAuth,
      incidents: {
        onIncident: relayIncidents.record,
        onIncidentConfigurations: relayIncidents.setConfigurations,
      },
      acceptanceTransport: acceptance?.transport,
      host: () => {
        if (!managedHost) throw new Error("messaging_not_started");
        return managedHost;
      },
      onStateChange: (states) => {
        pairedConnections.setUsableRelayRoutes(
          states
            .filter((state) => state.status === "ready")
            .map((state) => state.peerId ?? state.key)
        );
        void emitState();
      },
    })
  );
  function installRelayRouteFilter() {
    transport.setEligibleDialAddresses((addresses) =>
      managedController.eligibleDialAddresses(addresses)
    );
  }
  installRelayRouteFilter();
  let pairedConnections = createPairedPeerConnectionManager({
    transport,
    getPairedPeers: activeMemberReconnectPeers(identitySvc),
    onMembershipChanged: (listener) =>
      identitySvc.onMembershipChanged(listener),
  });
  function applyNetworkActivity(activity: NetworkActivity) {
    transport.setRelayActivity(activity);
    managedController.setActivity(activity);
    pairedConnections.setActivity(activity);
  }
  const networkActivity = observeElectronNetworkActivity({
    power: powerMonitor,
    net,
    onActivity: (activity) => {
      if (quitting || identityWork.isFenced()) return;
      applyNetworkActivity(activity);
      void emitState();
    },
    onRouteChanged: () => {
      if (!quitting && !identityWork.isFenced())
        void pairedConnections.reconnectNow();
    },
  });
  let messagingStarted = false;

  async function ensureMessagingStarted() {
    const generation = identityWork.generation();
    identityWork.assertOpen(generation);
    if (messagingStarted) return;
    const startingTransport = transport;
    try {
      await startingTransport.start();
      identityWork.assertOpen(generation);
      if (startingTransport !== transport)
        throw new Error("identity_runtime_retired");
      messagingStarted = true;
      managedHost = transport.managedRelayHost((connection) => {
        for (const state of managedController.states()) {
          if (state.peerId === connection.verifiedPeerId)
            void managedController.connectionLost(state.key, connection);
        }
      });
      await managedController
        .setConfigurations(managedConfigurations)
        .catch((error) => {
          (log as any).warn("Managed relay startup failed", {
            error: (error as Error).message,
          });
        });
      identityWork.assertOpen(generation);
    } catch (err) {
      messagingStarted = false;
      if (identityWork.isFenced() || identityWork.generation() !== generation)
        await startingTransport.stop();
      throw err;
    }
  }
  const iconBase = iconBasePath(
    app.isPackaged,
    process.resourcesPath,
    __dirnameFallback
  );
  const appIconPath = path.join(iconBase, "clipp-appicon-256.png");
  const trayIconPaths = trayIconCandidates(iconBase, process.platform);

  function dedupeMultiaddrs(values: string[]) {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const v of values) {
      if (!v || seen.has(v)) continue;
      seen.add(v);
      out.push(v);
    }
    return out;
  }

  function normalizeRelayAddrs(values: string[]) {
    const cleaned = values
      .map((v) => (typeof v === "string" ? v.trim() : ""))
      .filter(Boolean);
    const unique = dedupeMultiaddrs(cleaned);
    const valid: string[] = [];
    const invalid: Array<{ addr: string; error: string }> = [];
    for (const addr of unique) {
      const repaired = repairRelayAddr(addr);
      if (!repaired) {
        invalid.push({ addr, error: "unparseable" });
        continue;
      }
      try {
        // parse to ensure it is well-formed; discard if invalid
        multiaddr(repaired);
        valid.push(repaired);
      } catch (err: any) {
        invalid.push({ addr: repaired, error: err?.message || String(err) });
      }
    }
    if (invalid.length) {
      (log as any).warn?.("Invalid relay addrs filtered out", invalid);
    }
    return valid;
  }

  function repairRelayAddr(addr: string): string | null {
    const trimmed = (addr || "").trim();
    if (!trimmed) return null;
    // If there's accidental duplication after the peer id (e.g. ".../p2p/<id>141.147.116.147"),
    // keep only up to the peer-id segment.
    const p2pIdx = trimmed.indexOf("/p2p/");
    if (p2pIdx >= 0) {
      const candidate = trimmed.slice(0, p2pIdx) + trimmed.slice(p2pIdx);
      // strip any junk after peer id (non-base58 or trailing numbers)
      const match = candidate.match(
        /^(.*\/p2p\/[123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz]+)(?:[^123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz].*)?$/
      );
      if (match && match[1]) {
        return match[1];
      }
    }
    return trimmed;
  }

  function createElectronClipboardService() {
    return composeElectronClipboard({
      history,
      appliedSharingLifetime: () => sharingLifetimeMs,
      getSenderId: async () => {
        const id = await identitySvc.get();
        return id.deviceId;
      },
      readText: async () => {
        networkActivity.sample();
        try {
          return clipboard.readText() ?? "";
        } catch {
          return "";
        }
      },
      writeText: async (text: string) => {
        identityWork.assertOpen();
        clipboard.writeText(text);
      },
      onHistoryErrorChanged: (error) => {
        clipboardHistoryError = error;
        void emitState();
      },
    });
  }

  const clipboardSvc = createElectronClipboardService();
  const clipboardSync = createClipboardSyncManager({
    clipboard: clipboardSvc,
    history,
    isActiveMember: async (peerId) =>
      (await identitySvc.membershipStatus(peerId)) === "active",
    getLocalDeviceId: async () => {
      const id = await identitySvc.get();
      return id.deviceId;
    },
    autoSync,
  });
  const clipExchange = createClipExchangeRuntime({
    clipboardSync,
    history,
    getLocalDeviceId: async () => (await identitySvc.get()).deviceId,
    membershipStatus: (peerId) => identitySvc.membershipStatus(peerId),
    onMembershipChanged: (listener) =>
      identitySvc.onMembershipChanged(listener),
  });
  applyLiveAutoSync = (enabled) => clipExchange.setAutoSync(enabled);
  prepareIdentityRotationCleanup = () =>
    clipboardSync.prepareIdentityRotationCleanup();

  let pendingRequests: Array<{
    deviceId: string;
    deviceName: string;
    requestVersion: string;
    issuedAtUnixMs?: string;
  }> = [];
  let pairingPending:
    ReturnType<typeof createPendingTrustRequestCoordinator> | undefined;
  const cleanupRejectedPeer = createPairingRejectionCleanup({
    membership: identitySvc,
    isCurrentTransport: (remotePeerId, owner) =>
      owner === transport &&
      runtimeNetwork.getConnectedPeers().includes(remotePeerId),
    disconnect: (remotePeerId, owner) =>
      owner === transport ? transport.disconnect?.(remotePeerId) : undefined,
  });
  const pairingSessions = createPairingRuntimeSessions({
    identity: async () => {
      const current = await identitySvc.get();
      return {
        peerId: peerId.toString(),
        deviceName: current.deviceName,
        nameRevision: current.nameRevision ?? 0,
      };
    },
    send: (targetPeerId, frame) =>
      runtimeNetwork.send(PAIRING_PROTOCOL, targetPeerId, frame),
    sign: async (bytes) => {
      if (!privateKey) throw new Error("identity_unavailable");
      return privateKey.sign(bytes);
    },
    verify: verifyPairingTrustRequestSignature,
    membership: identitySvc,
    clock: systemRuntimeClock,
    connectionPath: (remotePeerId) => {
      const path = runtimeNetwork
        .getPeerConnectionInfo?.()
        .find((entry) => entry.peerId === remotePeerId)?.path;
      return path === "relay" ? "relayed" : (path ?? "unknown");
    },
    onRejected: (diagnostic) => {
      log.warn(diagnostic.event, diagnostic);
    },
    onRejectedPeer: cleanupRejectedPeer,
    onChanged: () => emitState(),
  });
  let mainWindow: BrowserWindow | null = null;
  let relayWindow: BrowserWindow | null = null;
  let tray: Tray | null = null;
  let shutdownStarted = false;
  let shutdownComplete = false;
  let runtimeShutdownHandler: (() => void | Promise<void>) | null = null;
  const pendingSelfPeerUpdates = new Set<Promise<void>>();
  const historyState = createHistoryStateReader(history);

  async function getState() {
    const pairingState = pairingSessions.snapshot();
    const suspended = identityWork.isFenced();
    const historyProjection = suspended
      ? {
          clips: [],
          pinnedIds: [],
          historyUnavailable: false,
          historyRefreshError: null,
        }
      : await historyState.read();
    const devices = suspended ? [] : await identitySvc.trustedDevices();
    const networkAvailable =
      !suspended && canAttemptNetwork(networkActivity.activity());
    const peers = networkAvailable ? transport.getConnectedPeers() : [];
    const peerConnections = networkAvailable
      ? (transport.getPeerConnectionInfo?.() ?? [])
      : [];
    const relayConnections = transport.getRelayConnectionInfo?.() ?? [];
    const identity =
      suspended || identityRotationRecovery
        ? null
        : toPublicDeviceIdentity(await identitySvc.get());
    return {
      clips: historyProjection.clips,
      devices,
      pending: suspended ? [] : pendingRequests,
      waiting: suspended ? [] : pairingState.waiting,
      pairingErrors: pairingState.errors,
      pairingState,
      peers,
      connectionStateKnown: !suspended && !identityRotationRecovery,
      peerConnections,
      relayConnections,
      identity,
      pinnedIds: historyProjection.pinnedIds,
      historyUnavailable: historyProjection.historyUnavailable,
      historyRefreshError: historyProjection.historyRefreshError,
      localRetentionMs,
      sharingLifetimeMs,
      autoSync: clipboardSync.isAutoSync(),
      clipboardHistoryError,
      historyPolicyError,
      identityRotationRecovery: suspended || identityRotationRecovery,
      identityResetState: startupResetState,
      identityRotationNotice: (await identityRotation.notice())?.reason ?? null,
      relayAddresses,
      managedRelayConfigurations: managedConfigurations,
      managedRelayStates: managedController.states().map((state) => {
        const config = managedConfigurations.find(
          (item) => item.key === state.key
        );
        return {
          ...state,
          warning:
            state.warning ??
            (config?.kind === "managed"
              ? managedAuth.warning(config.discoveryUrl)
              : undefined),
        };
      }),
    };
  }

  publishRetention = async () => {
    await emitState();
  };
  async function emitState() {
    if (quitting) return;
    await publishRuntimeState?.();
  }

  function scheduleSelfPeerUpdate(multiaddrs: string[]) {
    const cleaned = dedupeMultiaddrs(
      multiaddrs.filter((addr) => typeof addr === "string" && addr.length > 0)
    );
    if (quitting) return;

    const task = (async () => {
      try {
        if (quitting) return;
        await identitySvc.updateMultiaddrs(cleaned);
      } catch (err) {
        if (!quitting) {
          (log as any).warn("Failed to persist updated multiaddrs", err);
        }
        return;
      }
      if (!quitting) {
        await emitState();
      }
    })();

    pendingSelfPeerUpdates.add(task);
    task.finally(() => pendingSelfPeerUpdates.delete(task));
  }

  function bindTransportHandlers(target: any) {
    if (!target || (target as any).__clippBound) return;
    (target as any).__clippBound = true;
    target.onPeerConnected(() => void emitState());
    target.onPeerDisconnected(() => void emitState());
    target.onRelayConnectionChanged?.(() => void emitState());
    if (typeof target.onSelfPeerUpdate === "function") {
      target.onSelfPeerUpdate((multiaddrs: string[]) => {
        scheduleSelfPeerUpdate(multiaddrs);
      });
    }
  }

  async function startLocalServices() {
    const generation = identityWork.generation();
    identityWork.assertOpen(generation);
    historyRetentionCleanup ??= startHistoryRetentionCleanup(
      {
        pruneExpired: async () => {
          const maintenance = await retentionPreference.maintain();
          if (maintenance.recovered) {
            const snapshot = await settingsHandler.read();
            for (const window of BrowserWindow.getAllWindows())
              window.webContents.send("clipp:settings-update", snapshot);
          }
        },
      },
      undefined,
      (error) => {
        historyPolicyError = error ? "history_cleanup_failed" : null;
        void emitState();
      }
    );
    history.onChanged(() => {
      void emitState();
    });

    if (identityRotationLifecycle.startLocalOnlyIfRecovering()) return;

    pairingSessions.start();

    bindTransportHandlers(transport);
    await pairingPending?.start();
    identityWork.assertOpen(generation);
    clipExchange.startLocalCapture();
  }

  async function startNetworkServices() {
    const generation = identityWork.generation();
    identityWork.assertOpen(generation);
    await ensureMessagingStarted();
    identityWork.assertOpen(generation);
    await clipExchange.activateReadyTransport(transport);
    membershipReconciler.start();
    pairedConnections.start();
  }

  async function restartMessaging() {
    const generation = identityWork.generation();
    identityWork.assertOpen(generation);
    await managedController.stop().catch((error) => {
      (log as any).warn("Managed relay stop failed", {
        error: (error as Error).message,
      });
    });
    managedHost = null;
    try {
      const historyStopped = clipExchange.retireTransport();
      const reconnectsStopped = pairedConnections.stop();
      await transport.stop();
      await Promise.allSettled([historyStopped, reconnectsStopped]);
    } catch {
      // ignore stop failures
    }
    identityWork.assertOpen(generation);
    messagingStarted = false;
    transport = createLibp2pMessagingTransport({
      schedulePeerDiscovery: true,
      peerId,
      privateKey,
      relayAddresses,
      relayOnly,
      ...startupTransport,
      signedPeerRecordPersistence,
      isPeerKnown: async (remotePeerId) =>
        (await identitySvc.membershipStatus(remotePeerId)) === "active",
      isPeerRevoked: async (remotePeerId) =>
        (await identitySvc.membershipStatus(remotePeerId)) === "revoked",
    });
    installRelayRouteFilter();
    pairedConnections = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: activeMemberReconnectPeers(identitySvc),
      onMembershipChanged: (listener) =>
        identitySvc.onMembershipChanged(listener),
    });
    applyNetworkActivity(networkActivity.activity());
    bindTransportHandlers(transport);
    runtimeNetwork.bindCurrent();
    await ensureMessagingStarted();
    identityWork.assertOpen(generation);
    await clipExchange.activateReadyTransport(transport);
    pairedConnections.start();
    await emitState();
  }

  async function updateRelayAddresses(addrs: string[]) {
    relayAddresses = normalizeRelayAddrs(addrs.filter(Boolean));
    await kvStore.set("relayAddresses", relayAddresses);
    await restartMessaging();
  }

  notificationStatus.onChanged(() => {
    if (mainWindow && !mainWindow.webContents.isDestroyed())
      mainWindow.webContents.send("clipp:notification-availability-changed");
  });
  handleRuntime("clipp:notification-availability", () =>
    notificationStatus.refresh()
  );
  approvalEntries.onChanged(() => {
    if (mainWindow && !mainWindow.webContents.isDestroyed())
      mainWindow.webContents.send("clipp:approval-entries-changed");
  });
  handleRuntime("clipp:approval-entries", () => approvalEntries.read());
  handleRuntime("clipp:acknowledge-approval-entry", (event, id: unknown) => {
    if (
      event.sender === mainWindow?.webContents &&
      event.senderFrame === mainWindow.webContents.mainFrame &&
      typeof id === "string"
    )
      approvalEntries.acknowledge(id);
  });
  const taskActivation = createElectronTaskActivation(() => {
    if (!mainWindow || mainWindow.webContents.isDestroyed()) return false;
    mainWindow.webContents.send("clipp:task-activation");
    return true;
  });
  ipcMain.handle("clipp:task-input-ready", (event, value: unknown) => {
    if (
      !mainWindow ||
      event.sender !== mainWindow.webContents ||
      event.senderFrame !== mainWindow.webContents.mainFrame ||
      !value ||
      typeof value !== "object"
    )
      return;
    const { owner, ready } = value as { owner?: unknown; ready?: unknown };
    if (
      typeof owner === "string" &&
      owner.length <= 128 &&
      typeof ready === "boolean"
    )
      taskActivation.setReady(owner, ready);
  });

  const rendererHtml = path.join(__dirnameFallback, "renderer/index.html");
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  const trustedPairingDocuments = new Set([pathToFileURL(rendererHtml).href]);
  if (isDev && devUrl && URL.canParse(devUrl))
    trustedPairingDocuments.add(new URL(devUrl).href);

  function ownsPairingCamera(
    contents: WebContents | null,
    isMainFrame: boolean,
    url: string | undefined
  ) {
    return (
      !quitting &&
      !!mainWindow &&
      mainWindow.isVisible() &&
      !mainWindow.isMinimized() &&
      contents === mainWindow.webContents &&
      isMainFrame &&
      url === contents.getURL() &&
      trustedPairingDocuments.has(url)
    );
  }

  ipcMain.handle("clipp:pairing-camera-permission", (event) => {
    if (
      !ownsPairingCamera(
        event.sender,
        event.senderFrame === event.sender.mainFrame,
        event.senderFrame?.url
      ) ||
      (process.platform !== "darwin" && process.platform !== "win32")
    ) {
      return "unknown";
    }
    const access = systemPreferences.getMediaAccessStatus("camera");
    if (access === "denied" || access === "restricted") return "denied";
    return access === "granted" ? "granted" : "unknown";
  });

  function stopPairingCamera(contents: WebContents | undefined) {
    if (contents && !contents.isDestroyed())
      contents.send("clipp:pairing-camera-stopped");
  }

  function createWindow() {
    mainWindow = new BrowserWindow({
      width: 520,
      height: 760,
      minWidth: 320,
      minHeight: 350,
      show: false,
      backgroundColor: windowBackground(),
      autoHideMenuBar: true,
      icon: appIconPath,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    const contents = mainWindow.webContents;
    const stopCapture = () => stopPairingCamera(contents);
    // A running camera stream can keep Chromium's document visible when the window hides.
    mainWindow.on("hide", stopCapture);
    mainWindow.on("minimize", stopCapture);
    const windowSession = contents.session;
    windowSession.setPermissionCheckHandler(
      (contents, permission, _origin, details) =>
        permission !== "media" ||
        (details.mediaType === "video" &&
          ownsPairingCamera(
            contents,
            details.isMainFrame,
            details.requestingUrl
          ))
    );
    windowSession.setPermissionRequestHandler(
      (contents, permission, respond, details) => {
        if (permission === "media") {
          const types =
            "mediaTypes" in details ? details.mediaTypes : undefined;
          respond(
            types?.length === 1 &&
              types[0] === "video" &&
              ownsPairingCamera(
                contents,
                details.isMainFrame,
                details.requestingUrl
              )
          );
        } else {
          respond(permission !== "display-capture");
        }
      }
    );

    mainWindow.webContents.on(
      "did-start-navigation",
      (_event, _url, inPlace, isMainFrame) => {
        if (isMainFrame && !inPlace) taskActivation.invalidate();
      }
    );
    mainWindow.webContents.on("render-process-gone", () =>
      taskActivation.invalidate()
    );
    mainWindow.on("closed", () => {
      taskActivation.invalidate();
      mainWindow = null;
    });

    if (devUrl) {
      mainWindow.loadURL(devUrl).catch(() => {
        mainWindow?.loadFile(rendererHtml);
      });
    } else {
      mainWindow.loadFile(rendererHtml);
    }

    mainWindow.on("close", (event) => {
      if (quitting) return;
      event.preventDefault();
      stopCapture();
      mainWindow?.hide();
      if (process.platform === "darwin") app.dock?.hide();
    });

    mainWindow.once("ready-to-show", () => {
      mainWindow?.show();
    });

    taskActivation.activate();
    return mainWindow;
  }

  async function showWindow() {
    if (quitting) return;
    if (process.platform === "darwin") {
      try {
        await app.dock?.show();
      } catch (error) {
        log.warn("Dock icon could not be shown", error);
      }
    }
    if (quitting) return;
    if (!mainWindow) {
      createWindow();
    } else {
      showAndFocusWindow(mainWindow);
      taskActivation.activate();
    }
  }

  // TODO: make reusable component
  function buildRelayWindowHtml() {
    const placeholder = "/dns4/relay.example.com/tcp/443/wss/p2p/<relay-id>";
    return `
      <!doctype html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Relay addresses</title>
          <style>
            * { box-sizing: border-box; }
            body { margin:0; padding:16px; background:#0d1018; color:#e5e7eb; font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
            .card { background:#131623; border:1px solid rgba(255,255,255,0.08); border-radius:14px; padding:16px; box-shadow:0 12px 36px rgba(0,0,0,0.35); }
            h1 { margin:0 0 6px; font-size:18px; }
            p { margin:0 0 12px; color:#9ca3af; }
            textarea { width:100%; min-height:160px; resize:vertical; background:#0f1119; color:#f3f4f6; border:1px solid rgba(255,255,255,0.12); border-radius:10px; padding:10px; font: 13px/1.4 "SFMono-Regular", ui-monospace, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace; }
            textarea:focus { outline:1px solid #7c3aed; }
            .actions { display:flex; justify-content:flex-end; gap:8px; margin-top:12px; }
            button { border:none; border-radius:10px; padding:10px 14px; background:#7c3aed; color:#fff; font-weight:600; cursor:pointer; }
            button.secondary { background:rgba(255,255,255,0.08); color:#e5e7eb; }
            button:disabled { opacity:0.6; cursor:default; }
            .status { margin-top:8px; min-height:18px; font-size:12px; color:#9ca3af; }
            .status[data-tone="ok"] { color:#22c55e; }
            .status[data-tone="error"] { color:#f87171; }
          </style>
        </head>
        <body>
          <div class="card">
            <h1>Relay addresses</h1>
            <p>One address per line. Changes take effect immediately.</p>
            <textarea id="relayInput" placeholder="${placeholder}"></textarea>
            <div class="actions">
              <button id="saveBtn">Save</button>
              <button class="secondary" id="closeBtn">Close</button>
            </div>
            <div class="status" id="status"></div>
          </div>
          <script>
            (function() {
              const textarea = document.getElementById("relayInput");
              const saveBtn = document.getElementById("saveBtn");
              const closeBtn = document.getElementById("closeBtn");
              const status = document.getElementById("status");

              function setStatus(msg, tone) {
                status.textContent = msg || "";
                if (tone) status.dataset.tone = tone;
                else status.removeAttribute("data-tone");
              }

              async function loadState() {
                try {
                  const state = await window.clipp.getState();
                  textarea.value = (state?.relayAddresses || []).join("\\n");
                  setStatus("");
                } catch (err) {
                  void window.clipp.recordTroubleshootingEvents([{
                    at: Date.now(), level: "error", event: "Relay addresses could not load"
                  }]).catch(() => {});
                  setStatus("Failed to load current relays", "error");
                }
              }

              saveBtn.addEventListener("click", async () => {
                const addrs = textarea.value.split(/\\n+/).map((s) => s.trim()).filter(Boolean);
                saveBtn.disabled = true;
                setStatus("Saving…");
                try {
                  await window.clipp.setRelayAddresses(addrs);
                  setStatus("Saved", "ok");
                } catch (err) {
                  void window.clipp.recordTroubleshootingEvents([{
                    at: Date.now(), level: "error", event: "Relay addresses could not save"
                  }]).catch(() => {});
                  setStatus("Failed to save relay addresses", "error");
                } finally {
                  saveBtn.disabled = false;
                }
              });

              closeBtn.addEventListener("click", () => window.close());

              const unsubscribe = window.clipp.onUpdate?.((state) => {
                textarea.value = (state?.relayAddresses || []).join("\\n");
              });
              window.addEventListener("beforeunload", () => {
                if (unsubscribe) unsubscribe();
              });
              loadState();
            })();
          </script>
        </body>
      </html>
    `;
  }

  // TODO: make reusable component
  function openRelayWindow() {
    if (relayWindow && !relayWindow.isDestroyed()) {
      relayWindow.show();
      relayWindow.focus();
      return relayWindow;
    }
    relayWindow = new BrowserWindow({
      width: 480,
      height: 420,
      minWidth: 420,
      minHeight: 360,
      show: false,
      backgroundColor: windowBackground(),
      autoHideMenuBar: true,
      title: "Relay addresses",
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    relayWindow.once("closed", () => {
      relayWindow = null;
    });
    const html = buildRelayWindowHtml();
    relayWindow.loadURL(
      "data:text/html;charset=utf-8," + encodeURIComponent(html)
    );
    relayWindow.once("ready-to-show", () => {
      relayWindow?.show();
    });
    return relayWindow;
  }

  function pickTrayIcon(): Electron.NativeImage {
    return chooseTrayIcon(
      trayIconPaths,
      (candidate) => {
        const image = nativeImage.createFromPath(candidate);
        if (
          !image.isEmpty() &&
          process.platform === "darwin" &&
          candidate.endsWith("clipp-trayTemplate-16.png")
        ) {
          const retinaPath = path.join(
            iconBase,
            "clipp-trayTemplate-16@2x.png"
          );
          if (existsSync(retinaPath)) {
            image.addRepresentation({
              scaleFactor: 2,
              buffer: readFileSync(retinaPath),
              width: 32,
              height: 32,
            });
          }
        }
        return image;
      },
      () => nativeImage.createEmpty(),
      process.platform
    );
  }

  function createTray() {
    let icon = pickTrayIcon();
    if (icon.isEmpty()) {
      // Last resort: create a simple 1x1 icon to avoid crash/blank
      icon = nativeImage.createFromDataURL(
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAAWgmWQ0AAAAASUVORK5CYII="
      );
    }
    tray = new Tray(icon);
    const contextMenu = Menu.buildFromTemplate([
      { label: "Open Clipp", click: () => showWindow() },
      {
        label: "Quit",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]);
    tray.setToolTip("Clipp – clipboard sync");
    tray.setContextMenu(contextMenu);
    tray.on("click", () => showWindow());
  }

  async function shutdownServices() {
    quitting = true;
    networkActivity.stop();
    approvalEntries.clear();
    electronNotifications.closeAll();
    managedAuth.cancelAll();
    historyRetentionCleanup?.stop();
    historyRetentionCleanup = null;
    await pairingSessions.stop();
    await clipExchange.stop();
    pairedConnections.stop();
    await managedController
      .stop()
      .catch((error) => (log as any).warn("Managed relay stop failed", error));
    try {
      await transport.stop();
    } catch (err) {
      (log as any).warn("Messaging transport stop failed", err);
    }
    if (pendingSelfPeerUpdates.size > 0) {
      await Promise.allSettled(Array.from(pendingSelfPeerUpdates));
    }
    // Flush before closing the database so already-queued state reads can
    // finish with the storage owner still open. A stalled profile may time out.
    log.flushTroubleshootingNetworkObservations();
    let logFlushDeadline: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all([troubleshooting.flush(), relayIncidents.flush()]),
      new Promise<void>((resolve) => {
        logFlushDeadline = setTimeout(resolve, 250);
      }),
    ]);
    clearTimeout(logFlushDeadline);
    try {
      db.close();
    } catch (err) {
      (log as any).warn("Database close failed", err);
    }
  }

  const runtimeNotifications = electronNotifications.notifications;
  const runtimeNetwork = createRuntimeNetworkProxy(() => transport);
  const membershipReconciler = createMembershipReconciler({
    transport: runtimeNetwork,
    identity: identitySvc,
    ...createMembershipPeerRecordBridge({
      transport: runtimeNetwork,
      identity: identitySvc,
    }),
    onLocalRevoked: () => identityRotationLifecycle.rotateRevoked(),
    onChanged: emitState,
  });
  stopIdentityBoundServicesForRotation = async () => {
    networkActivity.stop();
    managedAuth.cancelAll();
    await managedController.stop().catch((error) => {
      (log as any).warn("Managed relay stop failed during identity rotation", {
        error: (error as Error).message,
      });
    });
    historyRetentionCleanup?.stop();
    historyRetentionCleanup = null;
    membershipReconciler.stop();
    await stopIdentityBoundRuntimeServices([
      () => pairingSessions.stop(),
      () => pairingPending?.stop(),
      () => clipExchange.stop(),
      () => pairedConnections.stop(),
      () => runtimeNetwork.stop(),
    ]);
    if (pendingSelfPeerUpdates.size > 0) {
      await Promise.allSettled(Array.from(pendingSelfPeerUpdates));
    }
    if (identityWork.isFenced()) await clipboardSvc.discardPending?.();
  };
  publishIdentityRecovery = emitState;
  startLocalIdentityRecovery = () => clipExchange.startLocalCapture();
  const runtimeAdapter = createElectronRuntimeAdapter({
    storage: kvStore,
    identityKey: IDENTITY_KEY,
    applicationStateKey: "runtimeApplicationState",
    initialApplicationState: () => ({}) as Record<string, unknown>,
    clipboard: {
      readText: async () => clipboard.readText() ?? "",
      writeText: async (text) => {
        identityWork.assertOpen();
        clipboard.writeText(text);
      },
    },
    notifications: runtimeNotifications,
    lifecycle: {
      onShutdown(handler) {
        runtimeShutdownHandler = handler;
        return () => {
          if (runtimeShutdownHandler === handler) runtimeShutdownHandler = null;
        };
      },
      openApprovalView: (selection) => {
        if (identityWork.isFenced()) return;
        approvalEntries.select(selection ?? { id: crypto.randomUUID() });
        showWindow();
      },
    },
    network: runtimeNetwork,
    clock: systemRuntimeClock,
    publicState: {
      read: getState,
      async publish(state) {
        BrowserWindow.getAllWindows().forEach((win) => {
          win.webContents.send("clipp:update", state);
        });
      },
    },
    relays: {
      readAddresses: async () => [...relayAddresses],
      async updateAddresses(addresses) {
        await updateRelayAddresses(addresses);
        return [...relayAddresses];
      },
    },
  });
  pairingPending = createPendingTrustRequestCoordinator({
    localPeerId: async () => peerId.toString(),
    store: createKVPendingTrustRequestStore({
      storage: identityWork.protectStorageWrites(resetStorage),
      key: "pairingPendingRequests",
    }),
    notifications: runtimeAdapter.notifications,
    lifecycle: runtimeAdapter.lifecycle,
    clock: systemRuntimeClock,
    verify: verifyPairingTrustRequestSignature,
    membership: identitySvc,
    sendResponse: (peerId, frame) =>
      runtimeNetwork.send(PAIRING_PROTOCOL, peerId, frame),
    responseIdentity: async () => {
      const identity = await identitySvc.get();
      return {
        deviceName: identity.deviceName,
        nameRevision: BigInt(identity.nameRevision ?? 0),
      };
    },
    connectionPath: (remotePeerId) => {
      const path = runtimeNetwork
        .getPeerConnectionInfo?.()
        .find((entry) => entry.peerId === remotePeerId)?.path;
      return path === "relay" ? "relayed" : (path ?? "unknown");
    },
    onRejected: (diagnostic) => {
      log.warn(diagnostic.event, diagnostic);
    },
    onRejectedPeer: cleanupRejectedPeer,
    onChanged: async (requests) => {
      pendingRequests = requests.map((request) => ({
        deviceId: request.initiatorPeerId,
        deviceName: request.deviceName,
        requestVersion: request.requestVersion,
        issuedAtUnixMs: request.issuedAtUnixMs,
      }));
      await emitState();
    },
  });
  function bindPairingHandler(target: Pick<typeof transport, "onMessage">) {
    target.onMessage(PAIRING_PROTOCOL, (from, frame, owner) => {
      void pairingSessions
        .receive(
          from,
          frame,
          (peerId, requestFrame, requestOwner) =>
            pairingPending?.receive(peerId, requestFrame, requestOwner) ??
            Promise.resolve(false),
          owner
        )
        .catch((error) => log.warn("Pairing message processing failed", error));
    });
  }
  bindPairingHandler(runtimeNetwork);
  const sharedRuntime = createRuntimeOrchestrator({
    adapter: runtimeAdapter,
    start: () =>
      startIdentityBoundRuntimeServices({
        workFence: identityWork,
        initializeIdentity: () => identityRotationLifecycle.initialize(),
        onServicesStarted: () => identityRotationLifecycle.servicesStarted(),
        startLocalServices,
        startNetworkServices,
        onNetworkingFailure: (error) => {
          (log as any).warn("Messaging start failed", error);
        },
      }),
    stop: shutdownServices,
  });
  publishRuntimeState = sharedRuntime.publishState;

  const ready = app.whenReady().then(async () => {
    if (quitting || stopped) return;
    networkActivity.start();
    createWindow();
    createTray();
    await sharedRuntime.start();
  });
  // Observe early rejection even before the composition caller receives its owner.
  void ready.catch(() => undefined);

  app.on("before-quit", (event) => {
    quitting = true;
    if (shutdownComplete) return;
    event.preventDefault();
    if (shutdownStarted) return;
    shutdownStarted = true;
    stopPairingCamera(mainWindow?.webContents);
    void (async () => {
      try {
        if (runtimeShutdownHandler) await runtimeShutdownHandler();
        else await shutdownServices();
      } finally {
        // Release native data-channel callbacks while Node's environment is still
        // alive; their finalizers can otherwise deadlock during process teardown.
        try {
          cleanupNativeWebRtc(__dirnameFallback);
        } catch (error) {
          log.warn("Native WebRTC cleanup failed", error);
        }
        shutdownComplete = true;
        app.quit();
      }
    })();
  });

  app.on("activate", () => {
    showWindow();
  });

  ipcMain.handle(
    "clipp:get-runtime-authority",
    () => pairingSessions.snapshot().sessionId
  );

  ipcMain.handle("clipp:get-state", async () => {
    return await getState();
  });

  ipcMain.handle("clipp:identity-reset", async (event, request: unknown) => {
    if (
      !mainWindow ||
      event.sender !== mainWindow.webContents ||
      event.senderFrame !== mainWindow.webContents.mainFrame ||
      !request ||
      typeof request !== "object" ||
      Array.isArray(request)
    )
      throw new Error("identity_reset_unauthorized");
    const value = request as Record<string, unknown>;
    if (value.action === "reconcile") return identityReset.reconcile();
    if (
      value.action === "begin" &&
      typeof value.operationId === "string" &&
      typeof value.reviewedPeerId === "string"
    )
      return identityReset.begin({
        operationId: value.operationId,
        reviewedPeerId: value.reviewedPeerId,
      });
    if (value.action === "resume" && typeof value.operationId === "string")
      return identityReset.resume({ operationId: value.operationId });
    if (value.action === "dismiss" && typeof value.receiptId === "string")
      return identityReset.dismiss({ receiptId: value.receiptId });
    if (
      value.action === "copyFormerPeerId" &&
      typeof value.receiptId === "string"
    ) {
      await identityReset.reconcile();
      const receipt =
        startupResetState?.phase === "idle"
          ? startupResetState.receipt
          : startupResetState?.phase === "completed"
            ? startupResetState.receipt
            : undefined;
      if (!receipt || receipt.receiptId !== value.receiptId)
        throw new Error("identity_reset_receipt_unavailable");
      return copyPayloadText(receipt.formerPeerId, (text) =>
        clipboard.writeText(text)
      );
    }
    throw new Error("identity_reset_invalid_request");
  });

  handleRuntime(
    "clipp:dismiss-pairing-outcome",
    (_event, { targetPeerId, expected }) => {
      if (
        typeof targetPeerId !== "string" ||
        typeof expected?.sessionId !== "string" ||
        typeof expected?.revision !== "number"
      )
        return false;
      return pairingSessions.dismissOutcome(targetPeerId, expected);
    }
  );

  handleRuntime("clipp:get-identity", async () => {
    const id = await identitySvc.get();
    return toPublicDeviceIdentity(id);
  });

  ipcMain.handle("clipp:get-initialization-error", async () => {
    return (await identityRepo.loadInitializationError?.()) ?? null;
  });

  handleRuntime("clipp:retry-identity-initialization", async () => {
    await identitySvc.retryInitialization();
    app.relaunch();
    app.exit(0);
  });

  handleRuntime(
    "clipp:rename-identity",
    async (_evt, payload: { name: string; expectedDeviceId: string }) => {
      await identitySvc.rename(payload.name, payload.expectedDeviceId);
      await emitState();
      return toPublicDeviceIdentity(await identitySvc.get());
    }
  );

  const relayMutationOwner = createRelayMutationOwner({
    read: () => managedConfigurations,
    load: async () => (await kvStore.get("managedRelayConfigurations")) ?? [],
    erase: (url) => managedAuth.erase(url),
    write: (next) => kvStore.set("managedRelayConfigurations", next),
    accept: (next) => {
      managedConfigurations = next;
      relayIncidents.setConfigurations(next);
    },
    apply: async (next) => {
      if (messagingStarted) await managedController.setConfigurations(next);
    },
    reconcile: emitState,
  });
  handleRuntime("clipp:refresh-managed-relays", () =>
    relayMutationOwner.refresh()
  );
  handleRuntime(
    "clipp:mutate-managed-relay",
    async (_evt, mutation: RelayMutation) => relayMutationOwner.mutate(mutation)
  );
  handleRuntime(
    "clipp:managed-relay-sign-in-action-rendered",
    (event, key: string, endpoint: string) => {
      if (
        mainWindow &&
        event.sender === mainWindow.webContents &&
        event.senderFrame === mainWindow.webContents.mainFrame &&
        typeof key === "string" &&
        typeof endpoint === "string"
      )
        managedController.signInActionRendered(key, endpoint);
    }
  );
  handleRuntime("clipp:managed-relay-login", async (_evt, key: string) =>
    performRelayAction(
      "authenticated",
      () => managedController.requestLogin(key),
      emitState
    )
  );
  handleRuntime("clipp:managed-relay-account", async (_evt, key: string) =>
    performRelayAction(
      "portal-opened",
      () => managedController.manageAccount(key),
      emitState
    )
  );
  handleRuntime("clipp:managed-relay-retry", async (_evt, key: string) =>
    performRelayAction(
      "retry-requested",
      () => managedController.retry(key),
      emitState
    )
  );

  handleRuntime(
    "clipp:set-local-retention",
    async (_evt, retentionMs: number) => {
      return settingsHandler.write({ localRetentionMs: retentionMs });
    }
  );

  handleRuntime("clipp:set-auto-sync", async (_evt, enabled: boolean) =>
    performAutoSyncSettingsAction(enabled, settingsHandler, {
      current: () => autoSync,
      reconcile: emitState,
    })
  );
  handleRuntime("clipp:refresh-auto-sync", async () => {
    await settingsHandler.read();
    await emitState();
    return true;
  });

  handleRuntime("clipp:reuse-clip", async (_evt, id: string) => {
    const outcome = await reuseRetainedClip(id, {
      history,
      clipboard: clipboardSvc,
    });
    await emitState();
    return { ok: true, outcome: outcome.status };
  });

  handleRuntime("clipp:share-now", async () => {
    const clip = await clipboardSvc.processLocalText(
      clipboard.readText() ?? "",
      {
        shareNow: true,
      }
    );
    if (clip) void pairedConnections.reconnectNow();
    await emitState();
    return { ok: true };
  });

  handleRuntime("clipp:delete-clip", async (_evt, id: string) => {
    await history.remove(id);
    await emitState();
  });

  handleRuntime("clipp:clear-history", async () => {
    try {
      await clipboardSvc.clearHistory(() => history.clearAll());
      log.info("Clipboard History cleared");
    } catch (err) {
      (log as any).error?.("Failed to clear history", err);
      throw err;
    } finally {
      await emitState();
    }
  });

  handleRuntime("clipp:unpair-device", async (_evt, id: string) => {
    await identitySvc.revoke(id);
    await emitState();
  });

  handleRuntime(
    "clipp:rename-device",
    async (_evt, payload: { id: string; name: string }) => {
      const device = await identitySvc.setLocalDeviceAlias(
        payload.id,
        payload.name
      );
      await emitState();
      return device;
    }
  );

  handleRuntime(
    "clipp:set-pin",
    async (_evt, payload: { id: string; pinned: boolean }) => {
      const pinnedIds = await history.setPinned(payload.id, payload.pinned);
      await emitState();
      return { pinnedIds };
    }
  );

  handleRuntime("clipp:dismiss-clipboard-history-error", async () => {
    clipboardSvc.dismissHistoryError?.();
  });

  handleRuntime("clipp:retry-history-cleanup", async () => {
    await historyRetentionCleanup?.retry();
  });

  handleRuntime("clipp:acknowledge-identity-rotation-notice", async () => {
    await identityRotation.acknowledgeNotice();
    await emitState();
  });

  handleRuntime(
    "clipp:respond-trust",
    async (_evt, payload: { accept: boolean; device: any }) => {
      const { accept, device } = payload;
      if (!pairingPending)
        return { ok: false, error: "stale_request", admitted: false };
      const result = await pairingPending.decide(
        device.deviceId,
        accept ? "accepted" : "rejected",
        device.requestVersion
      );
      try {
        await emitState();
      } catch {
        if (result.ok)
          return {
            ok: false,
            error: "cleanup_failed",
            admitted: result.admitted,
          };
      }
      return result;
    }
  );

  handleRuntime("clipp:pair-text", async (_evt, txt: string) => {
    const preflight = await preflightPairingTarget(txt, () =>
      peerId.toString()
    );
    if (!preflight.ok)
      return {
        ok: false,
        error:
          preflight.error === "invalid_pairing_target"
            ? "invalid"
            : preflight.error,
      };
    if (!privateKey)
      return { ok: false, error: "identity_unavailable" as const };
    try {
      await ensureMessagingStarted();
      const imported = await importPairingTargetAndRequest({
        target: preflight.target,
        network: runtimeNetwork,
        request: pairingSessions.request,
      });
      const { sessionId, revision } = pairingSessions.snapshot();
      return {
        ok: true,
        submission: {
          targetPeerId: imported.targetPeerId,
          deviceNameHint: imported.deviceNameHint,
          sessionId,
          revision,
        },
      };
    } catch {
      return { ok: false, error: "dial_failed" as const };
    }
  });

  handleRuntime("clipp:copy-pairing-text", (_event, text: string) =>
    copyPayloadText(text, (value) => {
      identityWork.assertOpen();
      clipboard.writeText(value);
    })
  );

  handleRuntime("clipp:open-qr-window", async () => {
    await ensureMessagingStarted();
    const id = await identitySvc.get();
    if (!transport.getSignedPeerRecord)
      throw new Error("signed_peer_record_unavailable");
    const signedPeerRecord = await transport.getSignedPeerRecord();
    const txt = encodePairingTarget({
      targetPeerId: peerId.toString(),
      signedPeerRecord,
      deviceNameHint: id.deviceName,
    });
    return createPairingCode(txt);
  });
  return {
    ready,
    activate: showWindow,
    publicState: getState,
    identityReset,
    stop: () =>
      (stopped ??= (async () => {
        await identityWork.acquireFence();
        try {
          await identityRotation.reconcileIdentityReset();
        } finally {
          await identityWork.acquireFence();
          await stopIdentityBoundServicesForRotation();
          await identityWork.quiesce();
          await stopIdentityBoundServicesForRotation();
          await sharedRuntime.stop();
        }
      })()),
  };
}
