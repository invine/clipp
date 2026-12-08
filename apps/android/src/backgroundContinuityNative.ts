import type { RuntimeNotificationAvailability } from "../../../packages/core/runtime/notifications";
import { isSharingLifetime } from "../../../packages/core/runtime/settingsAuthority";
import type {
  CameraPermissionState,
  PairingCameraAvailability,
} from "../../../packages/ui/src/pairingScan";
import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from "@capacitor/core";
import type {
  BackgroundConnectionState,
  BackgroundNotificationAvailability,
  AndroidBackgroundDiagnosticStatus,
  AndroidExplicitTextAction,
} from "./backgroundContinuity";

type NativePlatformInfo = AndroidBackgroundDiagnosticStatus & {
  apiLevel: number;
  continuityTraceEnabled?: boolean;
  userStopped: boolean;
  enabled: boolean;
  enabledPersistenceKnown: boolean;
  serviceRunning: boolean;
  actionToken: string | null;
  notificationAvailability: Exclude<
    BackgroundNotificationAvailability,
    "unknown"
  >;
};

export type NativeBackgroundContinuityPlugin = {
  getPairingNotificationAvailability(): Promise<
    Omit<RuntimeNotificationAvailability, "displayError">
  >;
  openPairingNotificationSettings(): Promise<void>;
  getCameraPermission(): Promise<{ state: CameraPermissionState }>;
  getCameraAvailability(): Promise<{ state: PairingCameraAvailability }>;
  getPlatformInfo(): Promise<NativePlatformInfo>;
  setEnabled(options: { enabled: boolean }): Promise<void>;
  start(options: {
    autoSync: boolean | null;
    servicePeerEngine?: boolean;
  }): Promise<void>;
  stop(): Promise<void>;
  heartbeat(options?: { tickAtMs: number }): Promise<void>;
  update(options: {
    state: BackgroundConnectionState;
    connectedTrustedDeviceCount: number;
    autoSync: boolean | null;
  }): Promise<void>;
  showReconnectNotification(): Promise<void>;
  openNotificationSettings(): Promise<void>;
  showControlFeedback(options: { message: string }): Promise<void>;
  exportDiagnostics(options?: {
    webViewTrace: readonly unknown[];
  }): Promise<void>;
  getExplicitTextActions(): Promise<{ actions: string }>;
  prepareExplicitTextAction(options: {
    actionId: string;
    clipId: string;
    capturedAt: number;
    sharingLifetimeMs?: number;
  }): Promise<void>;
  completeExplicitTextAction(options: { actionId: string }): Promise<void>;
  showExplicitTextFeedback(options: {
    state: "accepted" | "queued" | "failed";
  }): Promise<void>;
  getPendingClipboardApplication(): Promise<{ clipId?: string | null }>;
  setPendingClipboardApplication(options: { clipId: string }): Promise<void>;
  clearPendingClipboardApplication(): Promise<void>;
  addListener(
    eventName:
      | "action"
      | "runtimeLost"
      | "taskRemoved"
      | "activityState"
      | "explicitText",
    listenerFunc: (event: Record<string, unknown>) => void
  ): Promise<PluginListenerHandle>;
};

const NativeBackgroundContinuity =
  registerPlugin<NativeBackgroundContinuityPlugin>("BackgroundContinuity");

export type AndroidBackgroundNative = {
  pairingNotificationAvailability?(): Promise<
    Omit<RuntimeNotificationAvailability, "displayError">
  >;
  openPairingNotificationSettings?(): Promise<void>;
  cameraPermission?(): Promise<CameraPermissionState>;
  cameraAvailability?(): Promise<PairingCameraAvailability>;
  apiLevel(): Promise<number | undefined>;
  userStopped(): Promise<boolean>;
  enabled(): Promise<boolean>;
  isActionCurrent(
    token: unknown,
    action: "pause" | "resume" | "stop"
  ): Promise<boolean>;
  serviceState(): Promise<"running" | "stopped">;
  notificationAvailability(): Promise<
    Exclude<BackgroundNotificationAvailability, "unknown">
  >;
  setEnabled(enabled: boolean): Promise<void>;
  start(autoSync: boolean | null, servicePeerEngine?: boolean): Promise<void>;
  stop(): Promise<void>;
  traceHeartbeatTick(): number | undefined;
  heartbeat(tickAtMs?: number): Promise<void>;
  update(
    state: BackgroundConnectionState,
    connectedTrustedDeviceCount: number,
    autoSync: boolean | null
  ): Promise<void>;
  showReconnectNotification(): Promise<void>;
  diagnosticStatus(): Promise<AndroidBackgroundDiagnosticStatus>;
  openNotificationSettings(): Promise<void>;
  showControlFeedback(message: string): Promise<void>;
  exportDiagnostics(): Promise<void>;
  explicitTextActions(): Promise<AndroidExplicitTextAction[]>;
  prepareExplicitTextAction(
    actionId: string,
    event: { clipId: string; capturedAt: number; sharingLifetimeMs?: number }
  ): Promise<void>;
  completeExplicitTextAction(actionId: string): Promise<void>;
  showExplicitTextFeedback(
    state: "accepted" | "queued" | "failed"
  ): Promise<void>;
  pendingClipboardApplication(): Promise<string | null>;
  setPendingClipboardApplication(clipId: string): Promise<void>;
  clearPendingClipboardApplication(): Promise<void>;
  on(
    event:
      | "action"
      | "runtimeLost"
      | "taskRemoved"
      | "activityState"
      | "explicitText",
    handler: (event: Record<string, unknown>) => void
  ): Promise<() => void>;
};

function isNativeAndroid(): boolean {
  return Capacitor.getPlatform() === "android";
}

function parseExplicitTextActions(raw: string): AndroidExplicitTextAction[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is AndroidExplicitTextAction => {
      if (typeof value !== "object" || value === null) return false;
      const candidate = value as Partial<AndroidExplicitTextAction>;
      const event = candidate.event;
      return (
        typeof candidate.id === "string" &&
        typeof candidate.text === "string" &&
        (candidate.source === "process-text" || candidate.source === "send") &&
        (event === undefined ||
          (typeof event.clipId === "string" &&
            Number.isSafeInteger(event.capturedAt) &&
            (event.sharingLifetimeMs === undefined ||
              isSharingLifetime(event.sharingLifetimeMs))))
      );
    });
  } catch {
    return [];
  }
}

const WEBVIEW_TRACE_KEY = "clipp.continuityHeartbeatTrace";
const WEBVIEW_TRACE_LIMIT = 120;

function readWebViewTrace(): unknown[] {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(WEBVIEW_TRACE_KEY) ?? "[]"
    );
    return Array.isArray(stored) ? stored.slice(-WEBVIEW_TRACE_LIMIT) : [];
  } catch {
    return [];
  }
}

export function createAndroidBackgroundNative(
  native: NativeBackgroundContinuityPlugin = NativeBackgroundContinuity,
  isAvailable: () => boolean = isNativeAndroid
): AndroidBackgroundNative {
  let continuityTraceEnabled = false;
  const info = async (): Promise<NativePlatformInfo | null> => {
    if (!isAvailable()) return null;
    const platform = await native.getPlatformInfo();
    continuityTraceEnabled = platform.continuityTraceEnabled === true;
    return platform;
  };
  const traceWebView = (
    stage: "timer_tick" | "bridge_send" | "bridge_resolved" | "bridge_rejected",
    tickAtMs: number
  ): void => {
    try {
      const entries = readWebViewTrace();
      entries.push({
        stage,
        timestamp: Date.now(),
        tickAtMs,
        visible: document.visibilityState === "visible",
        focused: document.hasFocus(),
      });
      localStorage.setItem(
        WEBVIEW_TRACE_KEY,
        JSON.stringify(entries.slice(-WEBVIEW_TRACE_LIMIT))
      );
    } catch {
      // A storage failure must not interrupt the heartbeat.
    }
  };
  const invoke = async (operation: () => Promise<void>): Promise<void> => {
    if (!isAvailable()) return;
    try {
      await operation();
    } catch {
      // The experimental companion is unavailable on unsupported devices and web preview.
    }
  };

  return {
    async cameraAvailability() {
      if (!isAvailable()) return "unknown";
      try {
        const { state } = await native.getCameraAvailability();
        return state === "available" || state === "absent" ? state : "unknown";
      } catch {
        return "unknown";
      }
    },
    async cameraPermission() {
      if (!isAvailable()) return "unknown";
      try {
        const result = await native.getCameraPermission();
        return result.state === "granted" || result.state === "denied"
          ? result.state
          : "unknown";
      } catch {
        return "unknown";
      }
    },
    async apiLevel() {
      return (await info())?.apiLevel;
    },
    async userStopped() {
      return (await info())?.userStopped ?? false;
    },
    async enabled() {
      const current = await info();
      if (current?.enabledPersistenceKnown === false)
        throw new Error("background_persistence_unknown");
      return current?.enabled === true;
    },
    async isActionCurrent(token, action) {
      if (typeof token !== "string") return false;
      const current = await info();
      if (!current || current.enabledPersistenceKnown === false) return false;
      return action === "stop"
        ? current.userStopped && !current.enabled && !current.serviceRunning
        : current.enabled &&
            current.serviceRunning &&
            token === current.actionToken;
    },
    async serviceState() {
      return (await info())?.serviceRunning ? "running" : "stopped";
    },
    async pairingNotificationAvailability() {
      if (!isAvailable())
        return { app: "unsupported", channel: "not-applicable" };
      return native.getPairingNotificationAvailability();
    },
    async openPairingNotificationSettings() {
      if (!isAvailable()) throw new Error("notification_settings_unavailable");
      await native.openPairingNotificationSettings();
    },
    async notificationAvailability() {
      return (await info())?.notificationAvailability ?? "blocked";
    },
    async diagnosticStatus() {
      const platform = await info();
      return {
        observedBackgroundFailureCount: Math.max(
          0,
          Math.floor(platform?.observedBackgroundFailureCount ?? 0)
        ),
        supportState:
          platform?.supportState === "limited" ? "limited" : "unqualified",
        batteryOptimizationGuidance:
          platform?.batteryOptimizationGuidance === true,
      };
    },
    async setEnabled(enabled) {
      if (!isAvailable()) throw new Error("background_continuity_unavailable");
      await native.setEnabled({ enabled });
    },
    async start(autoSync, servicePeerEngine) {
      if (!isAvailable()) throw new Error("background_continuity_unavailable");
      await native.start(
        servicePeerEngine ? { autoSync, servicePeerEngine } : { autoSync }
      );
    },
    async stop() {
      if (!isAvailable()) throw new Error("background_continuity_unavailable");
      await native.stop();
    },
    traceHeartbeatTick() {
      if (!continuityTraceEnabled) return undefined;
      const tickAtMs = Date.now();
      traceWebView("timer_tick", tickAtMs);
      return tickAtMs;
    },
    heartbeat: async (tickAtMs) =>
      await invoke(async () => {
        if (tickAtMs === undefined) return await native.heartbeat();
        traceWebView("bridge_send", tickAtMs);
        try {
          await native.heartbeat({ tickAtMs });
          traceWebView("bridge_resolved", tickAtMs);
        } catch {
          traceWebView("bridge_rejected", tickAtMs);
        }
      }),
    async update(state, connectedTrustedDeviceCount, autoSync) {
      if (!isAvailable()) throw new Error("background_continuity_unavailable");
      await native.update({
        state,
        connectedTrustedDeviceCount,
        autoSync,
      });
    },
    async openNotificationSettings() {
      if (!isAvailable()) throw new Error("background_continuity_unavailable");
      await native.openNotificationSettings();
    },
    showControlFeedback: async (message) =>
      await invoke(() => native.showControlFeedback({ message })),
    showReconnectNotification: async () =>
      await invoke(() => native.showReconnectNotification()),
    async exportDiagnostics() {
      if (!isAvailable()) throw new Error("diagnostic_export_unavailable");
      await native.exportDiagnostics(
        continuityTraceEnabled
          ? { webViewTrace: readWebViewTrace() }
          : undefined
      );
    },
    async explicitTextActions() {
      if (!isAvailable()) return [];
      const result = await native.getExplicitTextActions();
      return parseExplicitTextActions(result.actions);
    },
    async prepareExplicitTextAction(actionId, event) {
      if (!isAvailable()) throw new Error("explicit_text_action_unavailable");
      await native.prepareExplicitTextAction({
        actionId,
        ...event,
      });
    },
    async completeExplicitTextAction(actionId) {
      if (!isAvailable()) throw new Error("explicit_text_action_unavailable");
      await native.completeExplicitTextAction({ actionId });
    },
    showExplicitTextFeedback: async (state) =>
      await invoke(() => native.showExplicitTextFeedback({ state })),
    async pendingClipboardApplication() {
      if (!isAvailable()) return null;
      const result = await native.getPendingClipboardApplication();
      return typeof result.clipId === "string" ? result.clipId : null;
    },
    async setPendingClipboardApplication(clipId) {
      if (!isAvailable())
        throw new Error("pending_clipboard_application_unavailable");
      await native.setPendingClipboardApplication({
        clipId,
      });
    },
    async clearPendingClipboardApplication() {
      if (!isAvailable()) return;
      await native.clearPendingClipboardApplication();
    },
    async on(event, handler) {
      if (!isAvailable()) return () => undefined;
      try {
        const listener = await native.addListener(event, handler);
        return () => void listener.remove();
      } catch {
        return () => undefined;
      }
    },
  };
}
