import { Socket } from "node:net";
import { registerHooks } from "node:module";
import { randomUUID } from "node:crypto";
import type { KVStorageBackend } from "../../../packages/core/trust/storage.js";
import type { DeviceIdentity } from "../../../packages/core/trust/identity.js";
import type { NetworkActivity } from "../../../packages/core/network/networkActivity.js";
import { RelayAccessError } from "../../../packages/core/network/managedRelayTokens.js";
import { peerIdFromPrivateKeyBase64 } from "../../../packages/core/network/peerId.js";
import { IDENTITY_KEY } from "../../../packages/core/trust/storage.js";
import * as log from "../../../packages/core/logger.js";
import { AndroidClient } from "../src/client.js";
import {
  createAndroidBackgroundNative,
  type NativeBackgroundContinuityPlugin,
} from "../src/backgroundContinuityNative.js";
import { createServicePeerHistory } from "../src/servicePeerHistory.js";
import { createServicePeerLogStore } from "../src/servicePeerLogs.js";
import { createServicePeerRpc } from "./service-rpc.js";

log.setConsoleLogLevel("error");

if (process.platform === "android") {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      return specifier === "@node-datachannel/android-arm64"
        ? {
            url: new URL("./android-datachannel.cjs", import.meta.url).href,
            shortCircuit: true,
          }
        : nextResolve(specifier, context);
    },
  });
}

const fd = Number(process.argv[3]);
if (!Number.isInteger(fd) || fd < 3)
  throw new Error("service_peer_socket_missing");

const allowedCommands = new Set([
  "getState",
  "getRuntimeAuthority",
  "getInitializationError",
  "getSettings",
  "setSettings",
  "setSharingLifetime",
  "setTheme",
  "getIdentity",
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

const socket = new Socket({ fd, readable: true, writable: true });
const rpc = createServicePeerRpc(socket, dispatch);
socket.once("close", () => process.exit(stopped ? 0 : 1));

const prefix = "clipp-android:";
const storage: KVStorageBackend = {
  async get<T>(key: string): Promise<T | undefined> {
    const { value } = await rpc.request<{ value: string | null }>(
      "preferences.get",
      { key: prefix + key }
    );
    return value === null ? undefined : (JSON.parse(value) as T);
  },
  async set(key, value) {
    await rpc.request("preferences.set", {
      key: prefix + key,
      value: JSON.stringify(value),
    });
  },
  async remove(key) {
    await rpc.request("preferences.remove", { key: prefix + key });
  },
};
const history = createServicePeerHistory({
  get: (params) => rpc.request("history.get", params),
  scan: (params) => rpc.request("history.scan", params),
  apply: (params) => rpc.request("history.apply", params),
});
const listeners = new Map<string, (event: Record<string, unknown>) => void>();
let relayCallback: ((url: string) => void) | undefined;

const nativeBackground = new Proxy({} as NativeBackgroundContinuityPlugin, {
  get(_object, method: string) {
    return (params?: object) => rpc.request(`continuity.${method}`, params);
  },
});

const background = createAndroidBackgroundNative(nativeBackground, () => true);
background.on = async (name, listener) => {
  listeners.set(name, listener);
  return () => {
    if (listeners.get(name) === listener) listeners.delete(name);
  };
};
background.start = async () => undefined;
background.stop = async () => undefined;
background.setEnabled = async () => undefined;
background.enabled = async () => true;
background.userStopped = async () => false;
background.serviceState = async () => "running";
background.update = async (state, connectedTrustedDeviceCount, autoSync) => {
  await publish("state", { state, connectedTrustedDeviceCount, autoSync });
};
background.heartbeat = async () => undefined;

function publish(name: string, data?: object) {
  return rpc.request("event", { name, data });
}

let owner: ReturnType<typeof AndroidClient.createRuntime> | undefined;
let logStore: ReturnType<typeof createServicePeerLogStore> | undefined;
let starting: Promise<unknown> | undefined;
let stopped = false;
let activity: Record<string, unknown> = {
  resumed: false,
  windowFocused: false,
};
let changed: Promise<unknown> | undefined;
let networkActivity: NetworkActivity = "active";

function updateNetworkActivity(next: unknown, routeChanged = false) {
  if (next !== "active" && next !== "quiet" && next !== "offline")
    throw new Error("invalid_service_network_activity");
  networkActivity = next;
  owner?.setNetworkActivity(next, routeChanged);
}

const snapshots = new Map<
  string,
  { json: string; offset: number; expires: number }
>();
const SNAPSHOT_CHARS = 96 * 1024;
const SNAPSHOT_LIFETIME_MS = 60_000;

async function snapshotPage(
  runtime: ReturnType<typeof AndroidClient.createRuntime>,
  cursor: unknown
) {
  const now = Date.now();
  for (const [id, snapshot] of snapshots) {
    if (snapshot.expires <= now) snapshots.delete(id);
  }
  let id: string;
  if (cursor === null || cursor === undefined) {
    // A slow consumer keeps at most one prior immutable snapshot while a
    // current UI query begins. The cursor reveals no device/Clip data.
    if (snapshots.size >= 2) snapshots.delete(snapshots.keys().next().value!);
    id = randomUUID();
    const json = JSON.stringify(await runtime.client.getState());
    if (snapshots.size >= 2) snapshots.delete(snapshots.keys().next().value!);
    snapshots.set(id, {
      json,
      offset: 0,
      expires: Date.now() + SNAPSHOT_LIFETIME_MS,
    });
  } else {
    if (typeof cursor !== "string")
      throw new Error("invalid_service_snapshot_cursor");
    id = cursor;
  }
  const snapshot = snapshots.get(id);
  if (!snapshot) throw new Error("service_snapshot_expired");
  let end = Math.min(snapshot.offset + SNAPSHOT_CHARS, snapshot.json.length);
  const tail = snapshot.json.charCodeAt(end - 1);
  // Keep the pair in one page so neither half crosses the native JSON bridge alone.
  if (end < snapshot.json.length && tail >= 0xd800 && tail <= 0xdbff) end--;
  const chunk = snapshot.json.slice(snapshot.offset, end);
  snapshot.offset = end;
  snapshot.expires = Date.now() + SNAPSHOT_LIFETIME_MS;
  snapshots.delete(id);
  if (snapshot.offset >= snapshot.json.length) return { chunk, next: null };
  const next = randomUUID();
  snapshots.set(next, snapshot);
  return { chunk, next };
}

async function start(relayTransport: unknown, appVersion: unknown) {
  if (
    relayTransport !== undefined &&
    relayTransport !== "wss" &&
    relayTransport !== "webrtc-direct"
  )
    throw new Error("invalid_service_relay_transport");
  if (stopped) throw new Error("service_peer_owner_stopped");
  if (owner) throw new Error("service_peer_owner_already_started");

  const identity = await storage.get<DeviceIdentity>(IDENTITY_KEY);
  if (
    !identity?.privateKey ||
    (await peerIdFromPrivateKeyBase64(identity.privateKey))?.toString() !==
      identity.deviceId ||
    (await storage.get("identityRotation")) !== undefined
  ) {
    throw new Error("existing_service_identity_unavailable");
  }

  // Resolve this explicitly. The shared transport can otherwise fall back to WSS
  // after a missing WebRTC dependency and leave an unqualified owner running.
  await import("@libp2p/webrtc");
  if (stopped) throw new Error("service_peer_owner_stopped");

  const diagnostics = createServicePeerLogStore(
    typeof appVersion === "string" ? appVersion : "unknown",
    {
      async read() {
        const { value } = await rpc.request<{ value: string | null }>(
          "diagnostics.read"
        );
        return value === null ? null : JSON.parse(value);
      },
      async write(snapshot) {
        await rpc.request("diagnostics.write", {
          value: JSON.stringify(snapshot),
        });
      },
    }
  );
  logStore = diagnostics;
  log.setTroubleshootingLogSink(diagnostics.append);

  const runtime = AndroidClient.createRuntime(
    undefined,
    {
      mode: "service",
      networkActivity,
      relayTransport,
      onAuthenticatedRelayTransport(transport) {
        void publish("relayTransport", { transport }).catch(() => undefined);
      },
      history,
      background,
      clipboard: {
        readText: async () =>
          (await rpc.request<{ value: string }>("clipboard.read")).value,
        writeText: async (text) => {
          await rpc.request("clipboard.write", { string: text });
        },
      },
      relaySecrets: {
        async readCredential(discoveryUrl) {
          const result = await rpc.request<{
            credential?: string | null;
            lost?: boolean;
          }>("relay.readCredential", { discoveryUrl });
          if (result.lost) throw new RelayAccessError("credential_lost");
          return result.credential ?? null;
        },
        async writeCredential(discoveryUrl, credential) {
          await rpc.request("relay.writeCredential", {
            discoveryUrl,
            credential,
          });
        },
        async eraseCredential(discoveryUrl) {
          await rpc.request("relay.eraseCredential", { discoveryUrl });
        },
        async openBrowser(url) {
          await rpc.request("relay.openBrowser", { url });
        },
        postToken: (discoveryUrl, form) =>
          rpc.request("relay.postToken", { discoveryUrl, form }),
        getTokenCapability: (discoveryUrl) =>
          rpc.request("relay.getTokenCapability", { discoveryUrl }),
        getDiscovery: (discoveryUrl, accessToken) =>
          rpc.request("relay.getDiscovery", { discoveryUrl, accessToken }),
        async onCallback(handler) {
          relayCallback = handler;
          return () => {
            if (relayCallback === handler) relayCallback = undefined;
          };
        },
      },
      restartRequired: async () => {
        await publish("restartRequired");
      },
      notify: async (message) => {
        await publish("notification", message);
      },
      dismissNotification: async (id) => {
        await publish("dismissNotification", { id });
      },
    },
    storage
  );
  owner = runtime;
  runtime.client.onUpdate(() => {
    changed ??= publish("changed")
      .catch(() => undefined)
      .finally(() => {
        changed = undefined;
      });
  });
  try {
    await runtime.start();
    if (stopped) throw new Error("service_peer_owner_stopped");
    listeners.get("activityState")?.(activity);
    return null;
  } catch (error) {
    await runtime.suspendForService().catch(() => undefined);
    throw error;
  }
}

async function dispatch(method: string, params: unknown) {
  const data =
    params && typeof params === "object"
      ? (params as Record<string, unknown>)
      : {};
  if (method === "start") {
    if (!starting && data.networkActivity !== undefined)
      updateNetworkActivity(data.networkActivity);
    starting ??= start(data.relayTransport, data.appVersion);
    return starting;
  }
  if (method === "stop") {
    stopped = true;
    snapshots.clear();
    await starting?.catch(() => undefined);
    try {
      await owner?.suspendForService();
    } finally {
      log.flushTroubleshootingNetworkObservations();
      await logStore?.flush();
    }
    // Let the RPC reply enter the socket write queue before closing the worker.
    setImmediate(() => socket.end());
    return null;
  }
  if (method === "networkActivity") {
    if (!starting || stopped) throw new Error("service_peer_owner_unavailable");
    updateNetworkActivity(data.activity, data.routeChanged === true);
    return null;
  }
  if (method === "activityState") {
    activity = {
      resumed: data.resumed === true,
      windowFocused: data.windowFocused === true,
    };
    listeners.get("activityState")?.(activity);
    return null;
  }
  if (!owner || stopped) throw new Error("service_peer_owner_unavailable");
  if (method === "explicitText") {
    listeners.get("explicitText")?.({});
    return null;
  }
  if (method === "relayCallback") {
    if (typeof data.url === "string") relayCallback?.(data.url);
    return null;
  }
  if (method === "notificationAction") {
    if (data.action === "pause" || data.action === "resume")
      return owner.client.setAutoSync(data.action === "resume");
    throw new Error("invalid_service_notification_action");
  }
  if (method === "invoke" && data.method === "flushTroubleshootingLogs") {
    log.flushTroubleshootingNetworkObservations();
    return (await logStore?.flush()) ?? false;
  }
  if (
    method === "invoke" &&
    data.method === "getStatePage" &&
    Array.isArray(data.args)
  )
    return snapshotPage(owner, data.args[0]);
  if (
    method === "invoke" &&
    typeof data.method === "string" &&
    allowedCommands.has(data.method) &&
    Array.isArray(data.args)
  ) {
    const client = owner.client as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    return client[data.method](...data.args);
  }
  throw new Error("invalid_service_peer_method");
}
