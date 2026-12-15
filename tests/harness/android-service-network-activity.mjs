import { build } from "esbuild";
import { privateKeyFromProtobuf } from "@libp2p/crypto/keys";
import { peerIdFromPrivateKey } from "@libp2p/peer-id";
import { PeerRecord, RecordEnvelope } from "@libp2p/peer-record";
import { multiaddr } from "@multiformats/multiaddr";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const repo = fileURLToPath(new URL("../..", import.meta.url));
await mkdir(join(repo, ".local"), { recursive: true });
const own = await mkdtemp(join(repo, ".local", "android-service-network-"));
let child;
let rpc;
let failureLog = "";
try {
  const helper = join(own, "helper.mjs");
  const worker = join(own, "service-engine.mjs");
  await build({
    stdin: {
      contents: `export {createServicePeerRpc} from "${repo}/apps/android/peer-engine/service-rpc"; export {generateIdentityKeyMaterial} from "${repo}/packages/core/trust/identity"; export {encodeHistoryBatchFrame, HISTORY_PROTOCOL} from "${repo}/packages/core/protocols/history";`,
      resolveDir: repo,
    },
    platform: "node",
    bundle: true,
    packages: "external",
    format: "esm",
    outfile: helper,
  });
  await build({
    entryPoints: [join(repo, "apps/android/peer-engine/service-entry.ts")],
    platform: "node",
    bundle: true,
    packages: "external",
    format: "esm",
    outfile: worker,
    plugins: [
      {
        name: "controlled-network",
        setup(builder) {
          builder.onResolve({ filter: /^@core\/network\/engine$/ }, () => ({
            path: "transport",
            namespace: "fixture",
          }));
          builder.onResolve({ filter: /^@libp2p\/webrtc$/ }, () => ({
            path: "webrtc",
            namespace: "fixture",
          }));
          builder.onLoad({ filter: /^webrtc$/, namespace: "fixture" }, () => ({
            contents: "export {};",
          }));
          builder.onLoad(
            { filter: /^transport$/, namespace: "fixture" },
            () => ({
              contents: `
            export function createLibp2pMessagingTransport() {
              let trustedPeer;
              let pending;
              let signedRecord;
              const streams = new Map();
              const connected = new Set();
              const reachability = new Set();
              process.on("message", async ({ signed, history }) => {
                if (signed && pending) {
                  signedRecord = Uint8Array.from(signed);
                  connected.add(trustedPeer);
                  for (const handler of reachability) handler(trustedPeer);
                  pending();
                }
                if (history && connected.has(trustedPeer)) {
                  await streams.get(history.protocol)(trustedPeer, (async function* () {
                    yield Uint8Array.from(history.frame);
                  })());
                  process.send({ historyReceived: true });
                }
              });
              return {
                start: async () => {},
                stop: async () => {},
                setRelayActivity: () => {},
                setEligibleDialAddresses: () => {},
                managedRelayHost: () => ({}),
                getConnectedPeers: () => [...connected],
                getSignedPeerRecordFor: async () => signedRecord,
                getPeerConnectionInfo: () => [...connected].map((peerId) => ({
                  peerId, path: "relay", hasRelay: true, hasDirect: false, addrs: [],
                })),
                onPeerConnected: (handler) => reachability.add(handler),
                onPeerDisconnected: () => {},
                subscribePeerReachability: (handler) => {
                  reachability.add(handler);
                  return () => reachability.delete(handler);
                },
                onSelfPeerUpdate: () => {},
                onMessage: () => {},
                onStream: (protocol, handler) => streams.set(protocol, handler),
                send: async () => {},
                sendStream: async () => {},
                async connect(peerId, signal) {
                  trustedPeer = peerId;
                  process.send({ dial: peerId });
                  await new Promise((resolve) => {
                    pending = resolve;
                    signal?.addEventListener("abort", () => {
                      process.send({ dialCanceled: true });
                      resolve();
                    }, { once: true });
                  });
                  pending = undefined;
                },
              };
            }
          `,
            })
          );
        },
      },
    ],
  });

  const {
    createServicePeerRpc,
    generateIdentityKeyMaterial,
    encodeHistoryBatchFrame,
    HISTORY_PROTOCOL,
  } = await import(helper);
  const [local, peer] = await Promise.all([
    generateIdentityKeyMaterial(),
    generateIdentityKeyMaterial(),
  ]);
  const preferences = new Map([
    [
      "clipp-android:localDeviceIdentity",
      JSON.stringify({
        deviceId: local.peerId,
        deviceName: "Android fixture",
        publicKey: local.publicKey,
        privateKey: local.privateKey,
        multiaddrs: [],
        createdAt: Date.now(),
        membershipView: {
          admittedPeerIds: [local.peerId, peer.peerId],
          revokedPeerIds: [],
        },
      }),
    ],
  ]);
  const states = [];
  const historyRows = new Map([["meta:imported-indexeddb-v1", true]]);
  let clipboardReads = 0;
  let clipboardWrites = 0;
  let dialCanceled = 0;
  let historyReceived = 0;
  const dials = [];
  child = spawn(process.execPath, [worker, "fixture-host", "3"], {
    stdio: ["ignore", "ignore", "pipe", "pipe", "ipc"],
  });
  const exited = once(child, "exit");
  child.stderr.on("data", (chunk) => (failureLog += chunk));
  child.on("message", (event) => {
    if (event.dial) dials.push(event.dial);
    if (event.dialCanceled) dialCanceled++;
    if (event.historyReceived) historyReceived++;
  });
  rpc = createServicePeerRpc(child.stdio[3], async (method, params) => {
    switch (method) {
      case "preferences.get":
        return { value: preferences.get(params.key) ?? null };
      case "preferences.set":
        preferences.set(params.key, params.value);
        return null;
      case "preferences.remove":
        preferences.delete(params.key);
        return null;
      case "history.get":
        return { value: historyRows.get(params.key) ?? null };
      case "history.scan":
        return {
          entries: [...historyRows.keys()]
            .sort()
            .filter((key) => params.after === null || key > params.after)
            .map((key) => [key, historyRows.get(key)]),
          next: null,
        };
      case "history.apply":
        if (params.clear) historyRows.clear();
        for (const key of params.deletes) historyRows.delete(key);
        for (const [key, value] of params.writes) historyRows.set(key, value);
        return null;
      case "continuity.getPlatformInfo":
        return {
          apiLevel: 31,
          enabled: true,
          serviceRunning: true,
          notificationAvailability: "available",
        };
      case "continuity.getExplicitTextActions":
        return { actions: "[]" };
      case "continuity.getPendingClipboardApplication":
        return {};
      case "clipboard.read":
        clipboardReads++;
        return { value: "sentinel" };
      case "clipboard.write":
        clipboardWrites++;
        return null;
      case "event":
        if (params.name === "state") states.push(params.data);
        return null;
      default:
        return null;
    }
  });

  const drain = () => new Promise((resolve) => setTimeout(resolve, 80));
  async function until(predicate) {
    const expires = Date.now() + 1_500;
    while (!predicate() && Date.now() < expires) await drain();
    assert.ok(predicate(), "worker did not report expected runtime state");
  }

  await rpc.request("start", { networkActivity: "offline" });
  await drain();
  assert.deepEqual(dials, [], "a service starting offline must not dial");
  await rpc.request("networkActivity", { activity: "quiet" });
  await until(() => dials.length === 1);
  await rpc.request("networkActivity", { activity: "offline" });
  await until(() => dialCanceled === 1);
  assert.deepEqual(dials, [peer.peerId]);

  const peerKey = privateKeyFromProtobuf(
    Buffer.from(peer.privateKey, "base64")
  );
  const direct = multiaddr("/ip4/192.0.2.1/tcp/32100/ws");
  const signedRecord = await RecordEnvelope.seal(
    new PeerRecord({
      peerId: peerIdFromPrivateKey(peerKey),
      multiaddrs: [direct],
    }),
    peerKey
  );

  await rpc.request("networkActivity", { activity: "quiet" });
  await until(() => dials.length === 2);
  await rpc.request("networkActivity", { activity: "quiet" });
  await rpc.request("networkActivity", { activity: "quiet" });
  child.send({ signed: [...signedRecord.marshal()] });
  await until(() =>
    states.some((state) => state.connectedTrustedDeviceCount === 1)
  );
  assert.deepEqual(dials, [peer.peerId, peer.peerId]);

  const now = Date.now();
  const missedClip = {
    id: randomUUID(),
    type: "text",
    content: "missed while offline",
    originPeerId: peer.peerId,
    capturedAt: now - 2_000,
    shareExpiresAt: now + 60_000,
  };
  const history = {
    protocol: HISTORY_PROTOCOL,
    frame: [...encodeHistoryBatchFrame({ clips: [missedClip] })],
  };
  child.send({ history });
  await until(() => historyReceived === 1);
  child.send({ history });
  await until(() => historyReceived === 2);
  const nodeState = await rpc.request("invoke", {
    method: "getState",
    args: [],
  });
  assert.deepEqual(
    nodeState.clips.map((clip) => clip.id),
    [missedClip.id]
  );
  assert.equal(clipboardReads, 0);
  assert.equal(clipboardWrites, 0);
  await rpc.request("networkActivity", { activity: "offline" });
  const offlineState = await rpc.request("invoke", {
    method: "getState",
    args: [],
  });
  assert.deepEqual(
    offlineState.peers,
    [],
    "an offline network must not report unusable connections"
  );
  await rpc.request("networkActivity", { activity: "quiet" });
  await rpc.request("notificationAction", { action: "pause" });
  await until(() => states.some((state) => state.autoSync === false));
  await rpc.request("networkActivity", {
    activity: "quiet",
    routeChanged: true,
  });
  await until(() => dials.length === 3);
  await rpc.request("networkActivity", { activity: "quiet" });
  const settings = await rpc.request("invoke", {
    method: "getSettings",
    args: [],
  });
  assert.equal(settings.snapshot.state.autoSync, false);
  await rpc.request("stop");
  const [code] = await exited;
  assert.equal(code, 0, failureLog);
  assert.deepEqual(dials, [
    peer.peerId,
    peer.peerId,
    `${direct}/p2p/${peer.peerId}`,
  ]);
  console.log("worker recovered without Activity");
} catch (error) {
  if (failureLog) console.error(failureLog);
  throw error;
} finally {
  rpc?.close();
  child?.kill();
  await rm(own, { recursive: true, force: true });
}
