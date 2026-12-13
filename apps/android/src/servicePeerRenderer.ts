import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from "@capacitor/core";
import { Clipboard } from "@capacitor/clipboard";
import { copyPayloadText } from "@core/clipboard/payloadCopy";
import type { SettingsSnapshot } from "@core/runtime/settingsAuthority";
import type { AndroidAppRuntime } from "./AndroidApp";
import { createAndroidBackgroundNative } from "./backgroundContinuityNative";
import {
  createAndroidRuntime,
  createServicePeerForegroundRuntime,
  type AndroidAppState,
  type AndroidClient,
} from "./client";
import {
  createServicePeerOwnership,
  type ServicePeerPhase,
} from "./servicePeerOwnership";
import type { AndroidTroubleshootingLogs } from "./troubleshootingLogs";

type ServicePeerPort = {
  available(): Promise<{ available: boolean }>;
  state(): Promise<{ phase: ServicePeerPhase }>;
  invoke(options: {
    method: string;
    args: unknown[];
  }): Promise<{ value: unknown }>;
  addListener(
    event: "changed" | "ownershipChanged",
    listener: () => void
  ): Promise<PluginListenerHandle>;
};

const service = registerPlugin<ServicePeerPort>("ServicePeerEngine");

export async function flushServicePeerTroubleshootingLogs(): Promise<boolean> {
  const result = await service.invoke({
    method: "flushTroubleshootingLogs",
    args: [],
  });
  return result.value === true;
}
type ForegroundRuntime = ReturnType<typeof createServicePeerForegroundRuntime>;

const serviceCommands = new Set([
  "getRuntimeAuthority",
  "getInitializationError",
  "getSettings",
  "setSettings",
  "getPairingCode",
  "pairFromText",
  "acceptRequest",
  "rejectRequest",
  "unpairDevice",
  "renameDevice",
  "renameIdentity",
  "dismissPairingOutcome",
  "getApprovalEntries",
  "acknowledgeApprovalEntry",
  "deleteClip",
  "reuseClip",
  "clearHistory",
  "setPinned",
  "dismissClipboardHistoryError",
  "retryHistoryCleanup",
  "setLocalRetention",
  "setAutoSync",
  "refreshAutoSync",
  "refreshBackgroundContinuity",
  "mutateManagedRelay",
  "refreshManagedRelays",
  "loginManagedRelay",
  "openManagedRelayAccount",
  "retryManagedRelay",
  "recordManagedRelaySignInAction",
  "acknowledgeIdentityRotationNotice",
  "shareCurrentClipboard",
]);

export async function createAndroidAppRuntime(
  logs?: AndroidTroubleshootingLogs
): Promise<AndroidAppRuntime> {
  if (
    Capacitor.getPlatform() !== "android" ||
    !(await service.available()).available
  )
    return createAndroidRuntime(logs);

  const background = createAndroidBackgroundNative();
  let foreground: ForegroundRuntime | undefined;
  let foregroundSubscriptions: Array<() => void> = [];
  let nativeSubscriptions: PluginListenerHandle[] = [];
  let lastState: AndroidAppState | undefined;
  let start: Promise<void> | undefined;
  let active = false;
  let version = 0;
  let autoSync: boolean | null = null;
  let servicePublish: Promise<void> | undefined;
  let publishAgain = false;
  const stateListeners = new Set<(state: AndroidAppState) => void>();
  const settingsListeners = new Set<(state: SettingsSnapshot) => void>();
  const notificationListeners = new Set<() => void>();

  function browser() {
    return (foreground ??= createServicePeerForegroundRuntime(logs));
  }

  function publishState(state: AndroidAppState) {
    lastState = state;
    for (const listener of stateListeners) listener(state);
  }

  function publishSettings(snapshot: SettingsSnapshot) {
    for (const listener of settingsListeners) listener(snapshot);
  }

  async function remote(method: string, args: unknown[] = []) {
    return (await service.invoke({ method, args })).value;
  }

  async function remoteState(): Promise<AndroidAppState> {
    const chunks: string[] = [];
    let cursor: string | null = null;
    let length = 0;
    do {
      const page = (await remote("getStatePage", [cursor])) as {
        chunk: string;
        next: string | null;
      };
      if (
        typeof page?.chunk !== "string" ||
        (page.next !== null &&
          (typeof page.next !== "string" || page.next === cursor))
      )
        throw new Error("service_peer_invalid_snapshot");
      length += page.chunk.length;
      if (length > 768 * 1024 * 1024 || chunks.length > 8192)
        throw new Error("service_peer_snapshot_too_large");
      chunks.push(page.chunk);
      cursor = page.next;
    } while (cursor);
    return JSON.parse(chunks.join("")) as AndroidAppState;
  }

  async function getState(): Promise<AndroidAppState> {
    const expected = version;
    if (ownership.mode() === "transition") {
      if (lastState) return lastState;
      throw new Error("service_peer_handoff_busy");
    }
    const state =
      ownership.mode() === "service"
        ? await remoteState()
        : await browser().client.getState();
    if (expected !== version) throw new Error("service_peer_owner_changed");
    lastState = state;
    return state;
  }

  function refreshServiceProjection() {
    if (!active || ownership.mode() !== "service") return;
    if (servicePublish) {
      publishAgain = true;
      return;
    }
    const expected = version;
    servicePublish = (async () => {
      const [state, result] = await Promise.all([
        getState(),
        remote("getSettings"),
      ]);
      if (!active || version !== expected) return;
      publishState(state);
      const settings = result as Awaited<
        ReturnType<AndroidClient["getSettings"]>
      >;
      if (settings?.ok && settings.snapshot) publishSettings(settings.snapshot);
    })()
      .catch(() => {})
      .finally(() => {
        servicePublish = undefined;
        if (publishAgain) {
          publishAgain = false;
          refreshServiceProjection();
        }
      });
  }

  async function startForeground() {
    const runtime = browser();
    foregroundSubscriptions = [
      runtime.client.onUpdate((state) => {
        if (ownership.mode() === "foreground") publishState(state);
      }),
      runtime.client.onSettingsUpdate((state) => {
        if (ownership.mode() === "foreground") publishSettings(state);
      }),
      runtime.client.onNotificationAvailabilityChanged(() => {
        for (const listener of notificationListeners) listener();
      }),
    ];
    await runtime.start();
  }

  async function suspendForeground() {
    const current = foreground;
    if (!current) return;
    await current.suspendForService();
    for (const unsubscribe of foregroundSubscriptions.splice(0)) unsubscribe();
    foreground = undefined;
  }

  const ownership = createServicePeerOwnership({
    state: async () => (await service.state()).phase,
    startForeground,
    suspendForeground,
    startService: async () => {
      if (!(await background.enabled())) await background.setEnabled(true);
      await background.start(autoSync, true);
    },
    stopService: async (disable) => {
      if (disable) await background.setEnabled(false);
      else await background.stop();
    },
    changed: () => {
      version++;
      if (ownership.mode() === "service") refreshServiceProjection();
      if (ownership.mode() === "foreground" && foreground) {
        void getState()
          .then(publishState)
          .catch(() => {});
        void foreground.client
          .getSettings()
          .then((result) => {
            if (result.ok && ownership.mode() === "foreground")
              publishSettings(result.snapshot);
          })
          .catch(() => {});
      }
    },
  });

  async function enable() {
    if (ownership.mode() === "foreground")
      autoSync = (await browser().client.getState()).autoSync ?? null;
    try {
      await ownership.enable();
    } catch (error) {
      await background.showControlFeedback(
        "The service peer engine could not start. Check Clipp's background mode to retry."
      );
      throw error;
    }
  }

  async function initialize() {
    active = true;
    nativeSubscriptions = await Promise.all([
      service.addListener("changed", refreshServiceProjection),
      service.addListener("ownershipChanged", () => {
        if (active) void ownership.attach().catch(() => {});
      }),
    ]);
    await ownership.attach();
    if (ownership.mode() === "foreground" && (await background.enabled()))
      await enable().catch(() => {});
  }

  const local = {
    getState,
    onUpdate(listener: (state: AndroidAppState) => void) {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    onSettingsUpdate(listener: (state: SettingsSnapshot) => void) {
      settingsListeners.add(listener);
      return () => {
        settingsListeners.delete(listener);
      };
    },
    onNotificationAvailabilityChanged(listener: () => void) {
      notificationListeners.add(listener);
      return () => {
        notificationListeners.delete(listener);
      };
    },
    async setBackgroundContinuity(enabled: boolean) {
      if (enabled) await enable();
      else {
        await ownership.disable();
        if (ownership.mode() === "foreground")
          await browser().client.refreshBackgroundContinuity();
      }
      return (await getState()).backgroundContinuity;
    },
    async copyPairingText(text: string) {
      return copyPayloadText(text, (value) =>
        Clipboard.write({ string: value })
      );
    },
  };

  const client = new Proxy<AndroidClient>(Object.create(null), {
    get(_target, name: string | symbol) {
      if (name === "troubleshootingLogs") return logs;
      if (typeof name !== "string") return undefined;
      if (Object.prototype.hasOwnProperty.call(local, name))
        return local[name as keyof typeof local];
      return (...args: unknown[]) => {
        if (ownership.mode() === "transition")
          return Promise.reject(new Error("service_peer_handoff_busy"));
        if (ownership.mode() === "service" && serviceCommands.has(name)) {
          const response = remote(name, args);
          if (name === "recordManagedRelaySignInAction") {
            void response.catch(() => {});
            return;
          }
          return response;
        }
        const current = browser().client;
        if (
          ownership.mode() === "service" &&
          ![
            "getNotificationAvailability",
            "requestNotificationPermission",
            "openNotificationSettings",
            "openBackgroundNotificationSettings",
            "exportBackgroundContinuityDiagnostics",
          ].includes(name)
        )
          return Promise.reject(new Error("service_peer_command_unavailable"));
        const method: unknown = Reflect.get(current, name);
        if (typeof method !== "function")
          throw new Error("unknown_android_client_method");
        return Reflect.apply(method, current, args);
      };
    },
  });

  async function resetOwner() {
    if (ownership.mode() !== "foreground") await ownership.disable();
    if (ownership.mode() !== "foreground")
      throw new Error("service_peer_handoff_busy");
    return browser().identityReset;
  }

  return {
    client,
    start: () =>
      (start ??= initialize().catch(async (error) => {
        active = false;
        await Promise.allSettled(
          nativeSubscriptions.splice(0).map((listener) => listener.remove())
        );
        start = undefined;
        throw error;
      })),
    stop: async () => {
      active = false;
      await Promise.all(
        nativeSubscriptions.splice(0).map((listener) => listener.remove())
      );
      await ownership.detach();
      start = undefined;
    },
    identityReset: {
      begin: async (request) => (await resetOwner()).begin(request),
      reconcile: async () => (await resetOwner()).reconcile(),
      resume: async (request) => (await resetOwner()).resume(request),
      dismiss: async (receiptId) => (await resetOwner()).dismiss(receiptId),
    },
  };
}
