import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { privateKeyFromProtobuf } from "@libp2p/crypto/keys";
import { peerIdFromPrivateKey } from "@libp2p/peer-id";
import { PeerRecord, RecordEnvelope } from "@libp2p/peer-record";
import { multiaddr } from "@multiformats/multiaddr";

export function createNetworkActivityFixture() {
  const power = new EventEmitter();
  let idle = "active";
  let online = false;
  let available = false;
  let localAddress = "192.0.2.100";
  let connected = false;
  let peer;
  let record;
  const dialed = [];
  const frames = [];
  const relayActivity = [];
  const streams = new Map();
  const events = new EventEmitter();
  let elapsed = 0;
  const now = performance.now.bind(performance);
  Object.defineProperty(performance, "now", { value: () => now() + elapsed });

  return {
    power: Object.assign(power, { getSystemIdleState: () => idle }),
    net: { isOnline: () => online },
    networkInterfaces: () => ({
      en0: [{ internal: false, address: localAddress }],
    }),
    createTransport: () => ({
      async start() {},
      async stop() {},
      setRelayActivity: (value) => relayActivity.push(value),
      setEligibleDialAddresses() {},
      managedRelayHost: () => ({}),
      getConnectedPeers: () => (connected ? [peer.peerId] : []),
      getPeerConnectionInfo: () =>
        connected
          ? [
              {
                peerId: peer.peerId,
                path: "relay",
                hasRelay: true,
                hasDirect: false,
                addrs: [],
              },
            ]
          : [],
      getSignedPeerRecordFor: async () => (connected ? record : undefined),
      onPeerConnected: (handler) => events.on("connect", handler),
      onPeerDisconnected: (handler) => events.on("disconnect", handler),
      subscribePeerReachability(handler) {
        events.on("reachability", handler);
        return () => events.off("reachability", handler);
      },
      onSelfPeerUpdate() {},
      onMessage() {},
      onStream: (protocol, handler) => streams.set(protocol, handler),
      async connect(target) {
        dialed.push(target);
        if (!available || target !== peer.peerId)
          throw new Error("fixture_route_unavailable");
        connected = true;
        events.emit("reachability", peer.peerId);
        events.emit("connect", peer.peerId);
      },
      async send(protocol, target, data) {
        frames.push({ protocol, target, data });
      },
      async sendStream(protocol, target, chunks) {
        for await (const data of chunks)
          frames.push({ protocol, target, data });
      },
    }),
    async seed(entry, directory) {
      const local = await entry.generateIdentityKeyMaterial();
      peer = await entry.generateIdentityKeyMaterial();
      const key = privateKeyFromProtobuf(
        Buffer.from(peer.privateKey, "base64")
      );
      record = (
        await RecordEnvelope.seal(
          new PeerRecord({
            peerId: peerIdFromPrivateKey(key),
            multiaddrs: [multiaddr("/ip4/192.0.2.1/tcp/32100/ws")],
          }),
          key
        )
      ).marshal();
      const database = entry.openDatabase(join(directory, "clipp.sqlite"));
      try {
        await new entry.SQLiteKVStore(database).set(entry.IDENTITY_KEY, {
          deviceId: local.peerId,
          deviceName: "Desktop fixture",
          publicKey: local.publicKey,
          privateKey: local.privateKey,
          multiaddrs: [],
          createdAt: Date.now(),
          membershipView: {
            admittedPeerIds: [local.peerId, peer.peerId],
            revokedPeerIds: [],
          },
        });
      } finally {
        database.close();
      }
    },
    async exercise({ entry, owner, window, call, clipboard, waitFor }) {
      const live = () =>
        frames
          .filter(({ protocol }) => protocol === entry.LIVE_CLIP_PROTOCOL)
          .map(({ data }) => entry.decodeLiveClipFrame(data).clip.content);
      const activity = () => relayActivity.at(-1);
      const stateHas = async (content) =>
        (await owner.publicState()).clips.some(
          (clip) => clip.content === content
        );
      const initial = await owner.publicState();
      assert.equal(initial.devices.length, 1);
      await delay(100);
      assert.deepEqual(dialed, [], "startup with no network must not dial");
      assert.equal(activity(), "offline");

      online = true;
      power.emit("on-battery");
      await waitFor(
        () => dialed.length === 1,
        "network return did not advance retry"
      );
      power.emit("resume");
      power.emit("on-ac");
      await delay(100);
      assert.equal(
        dialed.length,
        1,
        "duplicate wake and power hints defeated backoff"
      );

      assert.equal(window.close(), true);
      assert.equal(window.visible, false);
      await call("clipp:set-settings", { autoSync: false });
      clipboard.write("tray-only local Clip");
      await waitFor(
        () => stateHas("tray-only local Clip"),
        "tray capture was lost"
      );
      assert.deepEqual(
        live(),
        [],
        "Auto Sync off must retain only the local Clip"
      );
      available = true;
      clipboard.write("explicit Clip during backoff");
      await call("clipp:share-now");
      await waitFor(
        () => live().includes("explicit Clip during backoff"),
        "Share Now did not use the recovered route"
      );
      assert.deepEqual(live(), ["explicit Clip during backoff"]);
      assert.equal(dialed.length, 2);

      await call("clipp:set-settings", { autoSync: true });
      clipboard.write("live tray Clip");
      await waitFor(
        () => live().includes("live tray Clip"),
        "tray capture did not deliver"
      );
      idle = "idle";
      elapsed += 10_000;
      await waitFor(
        () => activity() === "quiet",
        "idle state did not defer optional work"
      );
      idle = "locked";
      power.emit("lock-screen");
      power.emit("on-ac");
      await delay(100);
      assert.equal(activity(), "quiet");

      power.emit("suspend");
      assert.equal(activity(), "suspended");
      connected = false;
      events.emit("reachability", peer.peerId);
      events.emit("disconnect", peer.peerId);
      online = false;
      power.emit("on-ac");
      elapsed += 3_600_000;
      await delay(100);
      assert.equal(activity(), "suspended", "power must not override suspend");
      assert.equal(dialed.length, 2);
      power.emit("resume");
      power.emit("resume");
      assert.equal(
        activity(),
        "offline",
        "resume must honor unavailable network"
      );
      await delay(100);
      assert.equal(dialed.length, 2);

      online = true;
      elapsed += 10_000;
      await waitFor(
        () => dialed.length === 3,
        "awake tray did not detect restored network"
      );
      assert.equal(
        activity(),
        "quiet",
        "a locked computer remains quiet after recovery"
      );
      const missed = {
        id: randomUUID(),
        type: "text",
        content: "missed clipboard history",
        originPeerId: peer.peerId,
        capturedAt: Date.now() - 1000,
        shareExpiresAt: Date.now() + 60_000,
      };
      for (let copy = 0; copy < 2; copy++)
        await streams.get(entry.HISTORY_PROTOCOL)(
          peer.peerId,
          (async function* () {
            yield entry.encodeHistoryBatchFrame({ clips: [missed] });
          })()
        );
      assert.equal(
        (await owner.publicState()).clips.filter(({ id }) => id === missed.id)
          .length,
        1
      );
      assert.equal(
        clipboard.read(),
        "live tray Clip",
        "history repair overwrote current clipboard"
      );
      await delay(5_100);
      assert.equal(
        dialed.length,
        3,
        "quiet recovery must defer optional direct probes"
      );
      localAddress = "192.0.2.101";
      power.emit("on-battery");
      await waitFor(
        () => dialed.length === 4,
        "a different local route did not advance recovery"
      );
      assert.match(dialed.at(-1), /^\/ip4\/192\.0\.2\.1\//);
      power.emit("on-ac");
      await delay(100);
      assert.equal(
        dialed.length,
        4,
        "an equivalent route must not advance a second probe"
      );

      idle = "active";
      power.emit("unlock-screen");
      await waitFor(
        () => dialed.length === 5,
        "active use did not allow a direct probe"
      );
      assert.match(dialed.at(-1), /^\/ip4\/192\.0\.2\.1\//);
      return { dialed, activity };
    },
  };
}
