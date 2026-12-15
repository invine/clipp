// Mock libp2p node creation to avoid ESM issues and heavy deps
jest.mock(
  "@multiformats/multiaddr",
  () => ({
    multiaddr: (addr: string) => ({
      toString: () => addr,
      encapsulate: (suffix: string) => ({
        toString: () => `${addr}${suffix}`,
        encapsulate: (suffix2: string) => ({
          toString: () => `${addr}${suffix}${suffix2}`,
        }),
      }),
      getPeerId: () => {
        const parts = addr.split("/p2p/");
        return parts.length > 1
          ? parts[parts.length - 1].split("/")[0]
          : undefined;
      },
    }),
  }),
  { virtual: true }
);

const protocolHandlers = new Map<string, any>();
const eventHandlers = new Map<string, any[]>();
let mockSelfMultiaddrs = ["/ip4/127.0.0.1/tcp/9/ws/p2p/mock-peer"];
const mockTransportManagerListen = jest.fn<Promise<void>, any[]>(
  async () => {}
);
const mockTransportManagerGetListeners = jest.fn<any[], any[]>(() => []);
const mockRegisterOnRendezvous = jest.fn<Promise<boolean>, any[]>(
  async () => true
);
const mockLookupRendezvousPeer = jest.fn<Promise<any[]>, any[]>(async () => []);
const mockUnregisterFromRendezvous = jest.fn<Promise<boolean>, any[]>(
  async () => true
);
const mockConsumePeerRecord = jest.fn<Promise<boolean>, any[]>(
  async () => true
);

jest.mock("../../../packages/core/network/node", () => ({
  createClipboardNode: jest.fn(async () => ({
    addEventListener: jest.fn((event: string, handler: any) => {
      const handlers = eventHandlers.get(event) || [];
      handlers.push(handler);
      eventHandlers.set(event, handlers);
    }),
    handle: jest.fn((protocol: string, handler: any) => {
      protocolHandlers.set(protocol, handler);
    }),
    start: jest.fn(),
    stop: jest.fn(),
    getConnections: jest.fn(() => []),
    getMultiaddrs: jest.fn(() => mockSelfMultiaddrs),
    dial: jest.fn(async (target: { toString(): string }) => {
      const value = target.toString();
      return {
        status: "open",
        remotePeer: {
          toString: () => value.split("/p2p/").at(-1)?.split("/")[0] || value,
        },
        remoteAddr: target,
      };
    }),
    dialProtocol: jest.fn(async () => ({
      send: jest.fn(() => true),
      onDrain: jest.fn(async () => {}),
      close: jest.fn(async () => {}),
      [Symbol.asyncIterator]: async function* () {},
    })),
    peerId: { toString: () => "mock-peer" },
    peerStore: {
      get: jest.fn(async () => ({
        peerRecordEnvelope: Uint8Array.of(1, 2, 3),
      })),
      consumePeerRecord: mockConsumePeerRecord,
      delete: jest.fn(async () => undefined),
    },
    components: {
      transportManager: {
        listen: mockTransportManagerListen,
        getListeners: mockTransportManagerGetListeners,
      },
    },
    services: { pubsub: {}, dht: {} },
  })),
}));

jest.mock("../../../packages/core/network/rendezvous", () => ({
  registerOnRendezvous: mockRegisterOnRendezvous,
  lookupRendezvousPeer: mockLookupRendezvousPeer,
  unregisterFromRendezvous: mockUnregisterFromRendezvous,
}));

jest.mock("../../../packages/core/network/peerId", () => ({
  deviceIdToPeerIdObject: async (peerId: string) => ({
    toString: () => peerId,
  }),
}));

import { createLibp2pMessagingTransport } from "../../../packages/core/network/engine";
import {
  CLIP_PROTOCOL,
  HISTORY_PROTOCOL,
  HISTORY_REQUEST_PROTOCOL,
} from "../../../packages/core/network/protocol";
import { encodeLiveClipFrame } from "../../../packages/core/protocols/liveClip";
import * as log from "../../../packages/core/logger";
import { createPairedPeerConnectionManager } from "../../../packages/core/network/pairedConnections";
import { createTroubleshootingLogStore } from "../../../packages/core/runtime/troubleshootingLogs";

const { createClipboardNode } = jest.requireMock(
  "../../../packages/core/network/node"
);

describe("Libp2pMessagingTransport", () => {
  beforeEach(() => {
    protocolHandlers.clear();
    eventHandlers.clear();
    mockSelfMultiaddrs = ["/ip4/127.0.0.1/tcp/9/ws/p2p/mock-peer"];
    mockTransportManagerListen.mockResolvedValue(undefined);
    mockTransportManagerGetListeners.mockReturnValue([]);
    mockConsumePeerRecord.mockResolvedValue(true);
    jest.clearAllMocks();
  });

  it("reports reconnect checks separately from attempted dials and retains the first failure", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-03T10:00:00Z"));
    const write = jest.fn(async () => {});
    const logs = createTroubleshootingLogStore({
      runtime: "electron",
      version: "1.2.3",
      sources: ["main"],
      persistence: { read: async () => undefined, write },
    });
    const detach = log.setTroubleshootingLogSink((event) =>
      logs.append("main", [event])
    );
    const peer = "private-peer";
    let devices: { deviceId: string }[] = [];
    const transport = createLibp2pMessagingTransport({});
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => devices,
    });

    try {
      await transport.start();
      const node = await createClipboardNode.mock.results[0].value;
      const connect = node.dial.getMockImplementation();
      const unreachable = new Error("PRIVATE_ADDRESS_FROM_DIAL");
      unreachable.name = "NoValidAddressesError";
      node.dial.mockRejectedValue(unreachable);

      manager.start();
      await jest.advanceTimersByTimeAsync(2_000);
      expect(node.dial).not.toHaveBeenCalled();

      devices = [{ deviceId: peer }];
      manager.membershipChanged();
      await jest.advanceTimersByTimeAsync(0);
      for (let attempt = 0; attempt < 7; attempt++)
        await manager.reconnectNow();
      expect(node.dial).toHaveBeenCalledTimes(8);
      const firstReport = await logs.exportReport();
      expect(firstReport).toMatch(
        /\[WARN\] main .* Connection dial .*"networkOutcome":"failed"/
      );
      expect(firstReport).toContain('"reason":"no_eligible_address"');

      node.dial.mockImplementation(connect);
      await manager.reconnectNow();
      expect(node.dial).toHaveBeenCalledTimes(9);
      log.flushTroubleshootingNetworkObservations();
      const report = await logs.exportReport();

      expect(report).toMatch(
        /Reconnect check .*"networkTrigger":"scheduled".*"networkOutcome":"checked"/
      );
      expect(report).toMatch(
        /Network work deferred .*"networkOutcome":"no_trusted_devices"/
      );
      expect(report).toMatch(/Connection dial .*"networkOutcome":"connected"/);
      for (const outcome of ["attempted", "failed"]) {
        const rows = report
          .split("\n")
          .filter(
            (row) =>
              row.includes("Connection dial") &&
              row.includes(`"networkOutcome":"${outcome}"`)
          );
        const count = rows.reduce(
          (sum, row) =>
            sum + Number(row.match(/"networkCount":(\d+)/)?.[1] ?? 0),
          0
        );
        expect(count).toBe(outcome === "attempted" ? 9 : 8);
        expect(
          rows.some(
            (row) => row.includes("observedFrom") && row.includes("observedTo")
          )
        ).toBe(true);
      }
      expect(report).not.toMatch(/private-peer|PRIVATE_ADDRESS_FROM_DIAL/);
      expect(write.mock.calls.length).toBeLessThanOrEqual(9);
    } finally {
      await manager.stop();
      await transport.stop();
      detach();
      jest.useRealTimers();
    }
  });

  it("returns no peers when not started", () => {
    const transport = createLibp2pMessagingTransport({
      isPeerKnown: async () => true,
    });
    expect(transport.getConnectedPeers()).toEqual([]);
  });

  it("refuses to restore reachability for a revoked Peer ID", async () => {
    const signedPeerRecordPersistence = {
      load: jest.fn(async () => ({ "revoked-peer": Uint8Array.of(1) })),
      save: jest.fn(async () => undefined),
      remove: jest.fn(async () => undefined),
    };
    const transport = createLibp2pMessagingTransport({
      isPeerRevoked: async () => true,
      signedPeerRecordPersistence,
    });
    await transport.start();

    expect(mockConsumePeerRecord).not.toHaveBeenCalled();
    expect(signedPeerRecordPersistence.remove).toHaveBeenCalledWith(
      "revoked-peer"
    );
    const node = await createClipboardNode.mock.results[0].value;
    expect(node.peerStore.delete).toHaveBeenCalledWith(
      expect.objectContaining({
        toString: expect.any(Function),
      })
    );
    await expect(
      transport.importSignedPeerRecord?.("revoked-peer", Uint8Array.of(1))
    ).rejects.toThrow("revoked_peer");
    await expect(transport.refreshPeerRecord?.("revoked-peer")).rejects.toThrow(
      "revoked_peer"
    );
  });

  it("reports reachability cleanup failure so revocation enforcement can retry", async () => {
    const signedPeerRecordPersistence = {
      load: jest.fn(async () => ({})),
      save: jest.fn(async () => undefined),
      remove: jest
        .fn()
        .mockRejectedValueOnce(new Error("storage_failed"))
        .mockResolvedValueOnce(undefined),
    };
    const transport = createLibp2pMessagingTransport({
      signedPeerRecordPersistence,
    });

    await expect(transport.forgetPeer?.("revoked-peer")).rejects.toThrow(
      "storage_failed"
    );
    await expect(
      transport.forgetPeer?.("revoked-peer")
    ).resolves.toBeUndefined();

    expect(signedPeerRecordPersistence.remove).toHaveBeenCalledTimes(2);
  });

  it("does not persist a Signed Peer Record that becomes revoked during verification", async () => {
    let revoked = false;
    let finishVerification: ((accepted: boolean) => void) | undefined;
    mockConsumePeerRecord.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishVerification = resolve;
        })
    );
    const signedPeerRecordPersistence = {
      load: jest.fn(async () => ({})),
      save: jest.fn(async () => undefined),
      remove: jest.fn(async () => undefined),
    };
    const transport = createLibp2pMessagingTransport({
      isPeerRevoked: async () => revoked,
      signedPeerRecordPersistence,
    });
    await transport.start();

    const importing = transport.importSignedPeerRecord?.(
      "revoked-peer",
      Uint8Array.of(9)
    );
    await Promise.resolve();
    revoked = true;
    await transport.forgetPeer?.("revoked-peer");
    finishVerification?.(true);

    await expect(importing).rejects.toThrow("revoked_peer");
    expect(signedPeerRecordPersistence.save).not.toHaveBeenCalled();
  });

  it("start and stop are idempotent", async () => {
    const transport = createLibp2pMessagingTransport({
      isPeerKnown: async () => true,
    });
    await transport.start();
    await transport.start();
    expect(createClipboardNode).toHaveBeenCalledTimes(1);
    await transport.stop();
    await transport.stop();
    const node = await createClipboardNode.mock.results[0].value;
    expect(node.stop).toHaveBeenCalledTimes(1);
  });

  it("stops the host when relay keep-alive tag removal fails", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const createNode = createClipboardNode.getMockImplementation();
    createClipboardNode.mockImplementationOnce(async (...args: any[]) => {
      const node = await createNode(...args);
      node.dial.mockResolvedValue({
        remotePeer: { toString: () => "relay" },
        close: jest.fn(async () => undefined),
      });
      node.peerStore.merge = jest.fn(async () => {
        throw new Error("peer store unavailable");
      });
      return node;
    });
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
    });
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;

    await expect(transport.stop()).resolves.toBeUndefined();

    expect(node.peerStore.merge).toHaveBeenCalledTimes(1);
    expect(node.stop).toHaveBeenCalledTimes(1);
  });

  it("passes direct upgrade options to the libp2p node", async () => {
    const transport = createLibp2pMessagingTransport({
      enableDCUtR: true,
      enableTcp: true,
    });

    await transport.start();

    expect(createClipboardNode).toHaveBeenCalledWith(
      expect.objectContaining({
        enableDCUtR: true,
        enableTcp: true,
      })
    );
    const canUpgrade =
      createClipboardNode.mock.calls[0][0].canUpgradeRelayConnection;
    expect(canUpgrade()).toBe(true);
    transport.setRelayActivity("quiet");
    expect(canUpgrade()).toBe(false);
    transport.setRelayActivity("active");
    expect(canUpgrade()).toBe(true);
    await transport.stop();
  });

  it("send uses MessageStream send/close", async () => {
    const transport = createLibp2pMessagingTransport({
      isPeerKnown: async () => true,
    });
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    await transport.send(
      CLIP_PROTOCOL,
      "/ip4/127.0.0.1/tcp/1/ws/p2p/mock",
      new Uint8Array([1, 2, 3])
    );
    const stream = await node.dialProtocol.mock.results[0].value;
    expect(node.dialProtocol).toHaveBeenCalledTimes(1);
    expect(stream.send).toHaveBeenCalledTimes(1);
    expect(stream.close).toHaveBeenCalledTimes(1);
  });

  it("times out and aborts a stalled outbound live stream write", async () => {
    jest.useFakeTimers();
    try {
      const transport = createLibp2pMessagingTransport({
        liveClipStreamIdleTimeoutMs: 25,
      });
      await transport.start();
      const node = await createClipboardNode.mock.results[0].value;
      const stream = {
        abort: jest.fn(),
        send: jest.fn(() => false),
        onDrain: jest.fn(() => new Promise<void>(() => {})),
        close: jest.fn(async () => {}),
      };
      node.dialProtocol.mockResolvedValueOnce(stream);

      const sending = transport.send(
        CLIP_PROTOCOL,
        "/ip4/127.0.0.1/tcp/1/ws/p2p/mock",
        new Uint8Array([1, 2, 3])
      );
      const rejection = expect(sending).rejects.toThrow(
        "live_clip_stream_timeout"
      );
      await jest.advanceTimersByTimeAsync(25);

      await rejection;
      expect(stream.abort).toHaveBeenCalledWith(
        expect.objectContaining({ message: "live_clip_stream_timeout" })
      );
      expect(stream.close).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("times out and aborts a stalled outbound live stream close", async () => {
    jest.useFakeTimers();
    try {
      const transport = createLibp2pMessagingTransport({
        liveClipStreamIdleTimeoutMs: 25,
      });
      await transport.start();
      const node = await createClipboardNode.mock.results[0].value;
      const stream = {
        abort: jest.fn(),
        send: jest.fn(() => true),
        close: jest.fn(() => new Promise<void>(() => {})),
      };
      node.dialProtocol.mockResolvedValueOnce(stream);

      const sending = transport.send(
        CLIP_PROTOCOL,
        "/ip4/127.0.0.1/tcp/1/ws/p2p/mock",
        new Uint8Array([1, 2, 3])
      );
      const rejection = expect(sending).rejects.toThrow(
        "live_clip_stream_timeout"
      );
      await jest.advanceTimersByTimeAsync(25);

      await rejection;
      expect(stream.abort).toHaveBeenCalledWith(
        expect.objectContaining({ message: "live_clip_stream_timeout" })
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("times out opening an outbound live stream and aborts it if it opens late", async () => {
    jest.useFakeTimers();
    try {
      const transport = createLibp2pMessagingTransport({
        liveClipStreamIdleTimeoutMs: 25,
      });
      await transport.start();
      const node = await createClipboardNode.mock.results[0].value;
      const stream = {
        abort: jest.fn(),
        send: jest.fn(() => true),
        close: jest.fn(async () => {}),
      };
      const resolveOpening = jest.fn();
      node.dialProtocol.mockReturnValueOnce(
        new Promise<typeof stream>((resolve) => {
          resolveOpening.mockImplementation(resolve);
        })
      );

      const sending = transport.send(
        CLIP_PROTOCOL,
        "/ip4/127.0.0.1/tcp/1/ws/p2p/mock",
        new Uint8Array([1, 2, 3])
      );
      const rejection = expect(sending).rejects.toThrow(
        "live_clip_stream_timeout"
      );
      await jest.advanceTimersByTimeAsync(25);
      await rejection;

      resolveOpening(stream);
      await jest.advanceTimersByTimeAsync(0);
      expect(stream.abort).toHaveBeenCalledWith(
        expect.objectContaining({ message: "live_clip_stream_timeout" })
      );
      expect(stream.send).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("aborts an in-progress outbound History stream when its signal is canceled", async () => {
    jest.useFakeTimers();
    try {
      const transport = createLibp2pMessagingTransport({
        historyStreamIdleTimeoutMs: 25,
      });
      await transport.start();
      const node = await createClipboardNode.mock.results[0].value;
      const stream = {
        abort: jest.fn(),
        send: jest.fn(() => false),
        onDrain: jest.fn(() => new Promise<void>(() => {})),
        close: jest.fn(() => new Promise<void>(() => {})),
      };
      node.dialProtocol.mockResolvedValueOnce(stream);
      const controller = new AbortController();
      const frames = {
        [Symbol.asyncIterator]() {
          let sent = false;
          return {
            next: async () => {
              if (sent)
                return await new Promise<IteratorResult<Uint8Array>>(() => {});
              sent = true;
              return { done: false as const, value: Uint8Array.of(1) };
            },
            return: async () =>
              await new Promise<IteratorResult<Uint8Array>>(() => {}),
          };
        },
      };

      const sending = transport.sendStream(
        HISTORY_PROTOCOL,
        "/ip4/127.0.0.1/tcp/1/ws/p2p/mock",
        frames,
        { signal: controller.signal }
      );
      await jest.advanceTimersByTimeAsync(0);
      controller.abort();
      const result = Promise.race([
        sending.then(
          () => "resolved",
          (error) => (error instanceof Error ? error.message : String(error))
        ),
        new Promise<string>((resolve) =>
          setTimeout(() => resolve("cleanup_stalled"), 1)
        ),
      ]);
      await jest.advanceTimersByTimeAsync(1);

      await expect(result).resolves.toBe("stream_cancelled");
      expect(stream.abort).toHaveBeenCalledWith(
        expect.objectContaining({ message: "stream_cancelled" })
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("enforces the History progress timeout and aborts a stalled stream", async () => {
    jest.useFakeTimers();
    try {
      const transport = createLibp2pMessagingTransport({
        historyStreamIdleTimeoutMs: 25,
      });
      await transport.start();
      const node = await createClipboardNode.mock.results[0].value;
      const stream = {
        abort: jest.fn(),
        send: jest.fn(() => false),
        onDrain: jest.fn(() => new Promise<void>(() => {})),
        close: jest.fn(async () => {}),
      };
      node.dialProtocol.mockResolvedValueOnce(stream);

      const sending = transport.sendStream(
        HISTORY_PROTOCOL,
        "/ip4/127.0.0.1/tcp/1/ws/p2p/mock",
        (async function* () {
          yield Uint8Array.of(1);
        })()
      );
      const rejection = expect(sending).rejects.toThrow(
        "history_stream_timeout"
      );
      await jest.advanceTimersByTimeAsync(25);

      await rejection;
      expect(stream.abort).toHaveBeenCalledWith(
        expect.objectContaining({ message: "history_stream_timeout" })
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("rejects when a queued WebRTC stream write fails after the data channel closes", async () => {
    const transport = createLibp2pMessagingTransport({
      isPeerKnown: async () => true,
    });
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    const err = new Error(
      "libdatachannel error while sending data channel message: DataChannel is closed"
    );
    const stream: any = {
      abort: jest.fn(),
      send: jest.fn(() => false),
      onDrain: jest.fn(async () => {
        stream.processSendQueue();
      }),
      close: jest.fn(async () => {}),
      processSendQueue: jest.fn(() => {
        throw err;
      }),
      [Symbol.asyncIterator]: async function* () {},
    };
    node.dialProtocol.mockResolvedValueOnce(stream);

    await expect(
      transport.send(
        CLIP_PROTOCOL,
        "/ip4/127.0.0.1/tcp/1/ws/p2p/mock",
        new Uint8Array([1, 2, 3])
      )
    ).rejects.toThrow("DataChannel is closed");
    expect(stream.abort).toHaveBeenCalledWith(err);
    expect(stream.close).not.toHaveBeenCalled();
  });

  it("connect dials multiaddr targets without opening a protocol stream", async () => {
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    const connected: string[] = [];
    transport.onPeerConnected((peerId) => connected.push(peerId));

    node.dial.mockImplementationOnce(
      async (address: { toString(): string }) => {
        const connection = {
          status: "open",
          remotePeer: { toString: () => "mock" },
          remoteAddr: address,
        };
        node.getConnections.mockReturnValue([connection]);
        return connection;
      }
    );
    await transport.connect("/ip4/127.0.0.1/tcp/1/ws/p2p/mock");

    expect(node.dial).toHaveBeenCalledTimes(1);
    expect(node.dialProtocol).not.toHaveBeenCalled();
    expect(connected).toEqual(["mock"]);
    expect(transport.getConnectedPeers()).toEqual(["mock"]);
  });

  it("redials a relay target after the previous peer connection closes", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const target = `${relay}/p2p-circuit/p2p/peer-1`;
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    const connection = {
      remotePeer: { toString: () => "peer-1" },
      remoteAddr: { toString: () => target },
    };

    eventHandlers.get("connection:open")?.[0]?.({ detail: connection });
    eventHandlers.get("connection:close")?.[0]?.({ detail: connection });
    await transport.connect(target);

    expect(node.dial).toHaveBeenCalledTimes(1);
    await transport.stop();
  });

  it("dials a peer ID through its imported certified relay address", async () => {
    const target =
      "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay/p2p-circuit/p2p/peer-1";
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    node.peerStore.get.mockResolvedValueOnce({
      addresses: [{ isCertified: true, multiaddr: { toString: () => target } }],
    });

    await transport.connect("peer-1");

    expect(node.dial.mock.calls[0][0].toString()).toBe(target);
    await transport.stop();
  });

  it("never dials a circuit route excluded by current relay ownership", async () => {
    const target =
      "/ip4/127.0.0.1/tcp/9999/ws/p2p/removed-relay/p2p-circuit/p2p/peer-1";
    const direct = "/ip4/127.0.0.1/tcp/1234/p2p/peer-1";
    const transport = createLibp2pMessagingTransport();
    transport.setEligibleDialAddresses((addresses) =>
      addresses.filter((address) => !address.includes("removed-relay"))
    );
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    node.peerStore.get.mockResolvedValueOnce({
      addresses: [{ multiaddr: { toString: () => target } }],
    });
    await expect(transport.connect("peer-1")).rejects.toThrow(
      "no_eligible_address"
    );
    await expect(transport.connect(target)).rejects.toThrow(
      "no_eligible_address"
    );
    expect(node.dial).not.toHaveBeenCalled();
    await transport.connect(direct);
    expect(node.dial.mock.calls[0][0].toString()).toBe(direct);
    await transport.stop();
  });

  it("forces a direct dial while retaining the working relay connection", async () => {
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    node.getConnections.mockReturnValue([
      {
        remotePeer: { toString: () => "peer-1" },
        remoteAddr: {
          toString: () =>
            "/ip4/127.0.0.1/tcp/9/ws/p2p/relay/p2p-circuit/p2p/peer-1",
        },
        status: "open",
      },
    ]);
    await transport.connect(
      "/ip4/127.0.0.1/tcp/9/ws/p2p/relay/p2p-circuit/webrtc/p2p/peer-1"
    );
    expect(node.dial).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ force: true })
    );
    await transport.stop();
  });

  it("does not force a second circuit to a peer via a WebRTC Direct relay address", async () => {
    const rtcCircuit =
      "/ip4/192.0.2.1/udp/443/webrtc-direct/p2p/relay/p2p-circuit/p2p/peer-1";
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const node = await createClipboardNode.mock.results.at(-1).value;
    node.getConnections.mockReturnValue([
      {
        status: "open",
        remotePeer: { toString: () => "peer-1" },
        remoteAddr: { toString: () => rtcCircuit },
        limits: {},
      },
    ]);

    await transport.connect(rtcCircuit);

    expect(node.dial).not.toHaveBeenCalled();
    await transport.stop();
  });

  it("delivers pairing responses on the open direct connection during relay replacement", async () => {
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    const stream = {
      send: jest.fn(() => true),
      close: jest.fn(async () => {}),
    };
    const staleStream = jest.fn(async () => {
      throw new Error("connection_closed");
    });
    const directStream = jest.fn(async () => stream);
    node.getConnections.mockReturnValue([
      {
        remotePeer: { toString: () => "peer-1" },
        status: "closing",
        newStream: staleStream,
        remoteAddr: {
          toString: () =>
            "/ip4/127.0.0.1/tcp/9/ws/p2p/relay/p2p-circuit/p2p/peer-1",
        },
      },
      {
        remotePeer: { toString: () => "peer-1" },
        status: "open",
        newStream: directStream,
        remoteAddr: { toString: () => "/ip4/127.0.0.1/tcp/9/ws/p2p/peer-1" },
      },
    ]);
    await expect(
      transport.send("/clipp/pairing/1.0.0", "peer-1", Uint8Array.of(1))
    ).resolves.toBeUndefined();
    expect(directStream).toHaveBeenCalled();
    expect(staleStream).not.toHaveBeenCalled();
    await transport.stop();
  });

  it("probes direct again after a direct connection closes while relay survives", async () => {
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    const relay = {
      remotePeer: { toString: () => "peer-1" },
      status: "open",
      remoteAddr: {
        toString: () =>
          "/ip4/127.0.0.1/tcp/9/ws/p2p/relay/p2p-circuit/p2p/peer-1",
      },
    };
    const direct = {
      ...relay,
      remoteAddr: { toString: () => "/ip4/127.0.0.1/tcp/9/ws/p2p/peer-1" },
    };
    node.getConnections.mockReturnValue([relay, direct]);
    eventHandlers.get("connection:open")?.[0]?.({ detail: relay });
    eventHandlers.get("connection:open")?.[0]?.({ detail: direct });
    node.getConnections.mockReturnValue([relay]);
    eventHandlers.get("connection:close")?.[0]?.({ detail: direct });
    await transport.connect(
      "/ip4/127.0.0.1/tcp/9/ws/p2p/relay/p2p-circuit/webrtc/p2p/peer-1"
    );
    expect(node.dial).toHaveBeenCalledTimes(1);
    await transport.stop();
  });

  it("releases an idle relay after a direct upgrade", async () => {
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    const relay = {
      remotePeer: { toString: () => "peer-1" },
      status: "open",
      streams: [],
      remoteAddr: {
        toString: () =>
          "/ip4/127.0.0.1/tcp/9/ws/p2p/relay/p2p-circuit/p2p/peer-1",
      },
      close: jest.fn(async () => {}),
    };
    const direct = {
      ...relay,
      remoteAddr: {
        toString: () =>
          "/ip4/127.0.0.1/tcp/9/ws/p2p/relay/p2p-circuit/webrtc/p2p/peer-1",
      },
    };
    node.getConnections.mockReturnValue([relay, direct]);
    eventHandlers.get("connection:open")?.[0]?.({ detail: direct });
    await Promise.resolve();
    expect(relay.close).toHaveBeenCalledTimes(1);
    await transport.stop();
  });

  it("retains a relay with a pairing stream until it drains and cancels cleanup if direct fails", async () => {
    jest.useFakeTimers();
    const transport = createLibp2pMessagingTransport();
    try {
      await transport.start();
      const node = await createClipboardNode.mock.results[0].value;
      const relay = {
        remotePeer: { toString: () => "peer-1" },
        status: "open",
        streams: [{ protocol: "/clipp/pairing/1.0.0", status: "open" }],
        remoteAddr: {
          toString: () =>
            "/ip4/127.0.0.1/tcp/9/ws/p2p/relay/p2p-circuit/p2p/peer-1",
        },
        close: jest.fn(async () => {}),
      };
      const direct = {
        ...relay,
        streams: [],
        remoteAddr: { toString: () => "/ip4/127.0.0.1/tcp/9/ws/p2p/peer-1" },
      };
      node.getConnections.mockReturnValue([relay, direct]);
      eventHandlers.get("connection:open")?.[0]?.({ detail: direct });
      await jest.advanceTimersByTimeAsync(1000);
      expect(relay.close).not.toHaveBeenCalled();
      node.getConnections.mockReturnValue([relay]);
      relay.streams = [];
      await jest.advanceTimersByTimeAsync(1000);
      expect(relay.close).not.toHaveBeenCalled();
    } finally {
      await transport.stop();
      jest.useRealTimers();
    }
  });

  it("reconnects the intended member through a peer-store address without a destination suffix", async () => {
    const base = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay/p2p-circuit";
    const target = `${base}/p2p/peer-1`;
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    node.peerStore.get.mockResolvedValueOnce({
      addresses: [{ isCertified: true, multiaddr: { toString: () => base } }],
    });
    // A bare circuit address resolves to the existing relay connection in libp2p.
    node.dial.mockImplementation(async (address: { toString(): string }) => {
      const connection = {
        status: "open",
        remotePeer: {
          toString: () => (address.toString() === target ? "peer-1" : "relay"),
        },
        remoteAddr: address,
      };
      node.getConnections.mockReturnValue([connection]);
      return connection;
    });

    await transport.connect("peer-1");

    expect(transport.getConnectedPeers()).toEqual(["peer-1"]);
    expect(node.dial.mock.calls[0][0].toString()).toBe(target);
    await transport.stop();
  });

  it("rejects a relay connection returned instead of the intended member", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
    });
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    node.dial.mockResolvedValue({
      status: "open",
      remotePeer: { toString: () => "relay" },
      remoteAddr: { toString: () => relay },
    });

    try {
      await expect(
        transport.connect(`${relay}/p2p-circuit/p2p/peer-1`)
      ).rejects.toThrow("peer_identity_mismatch");
      expect(transport.getConnectedPeers()).not.toContain("peer-1");
    } finally {
      await transport.stop();
    }
  });

  it("closes a newly opened scheduled dial that resolves after cancellation", async () => {
    const target = "/ip4/127.0.0.1/tcp/1234/p2p/peer-1";
    const transport = createLibp2pMessagingTransport({
      isPeerKnown: async () => true,
    });
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    const connection = {
      status: "open",
      remotePeer: { toString: () => "peer-1" },
      remoteAddr: { toString: () => target },
      close: jest.fn(async () => {
        node.getConnections.mockReturnValue([]);
      }),
    };
    const controller = new AbortController();
    node.dial.mockImplementationOnce(async () => {
      node.getConnections.mockReturnValue([connection]);
      controller.abort();
      return connection;
    });

    try {
      await expect(
        transport.connect(target, controller.signal)
      ).rejects.toThrow();
      expect(transport.getConnectedPeers()).not.toContain("peer-1");
      expect(connection.close).toHaveBeenCalledTimes(1);
    } finally {
      await transport.stop();
    }
  });

  it("preserves a scheduled dial shared by a still-active attempt", async () => {
    const target = "/ip4/127.0.0.1/tcp/1234/p2p/peer-1";
    const transport = createLibp2pMessagingTransport({
      isPeerKnown: async () => true,
    });
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    const connection = {
      status: "open",
      remotePeer: { toString: () => "peer-1" },
      remoteAddr: { toString: () => target },
      close: jest.fn(async () => undefined),
    };
    let finish!: (connection: unknown) => void;
    const result = new Promise((resolve) => {
      finish = resolve;
    });
    node.dial
      .mockImplementationOnce((_target: unknown, options: any) => {
        options.onProgress({ type: "dial-queue:add-to-dial-queue" });
        return result;
      })
      .mockImplementationOnce((_target: unknown, options: any) => {
        options.onProgress({ type: "dial-queue:already-in-dial-queue" });
        return result;
      });
    const controller = new AbortController();
    try {
      const cancelled = expect(
        transport.connect(target, controller.signal)
      ).rejects.toThrow();
      await new Promise((resolve) => setImmediate(resolve));
      const ongoing = transport.connect(target);
      await new Promise((resolve) => setImmediate(resolve));
      expect(node.dial).toHaveBeenCalledTimes(2);
      controller.abort();
      node.getConnections.mockReturnValue([connection]);
      finish(connection);
      await cancelled;
      await ongoing;
      expect(transport.getConnectedPeers()).toContain("peer-1");
      expect(connection.close).not.toHaveBeenCalled();
    } finally {
      await transport.stop();
    }
  });

  it("retries an aborted direct connection instead of treating its retained node entry as connected", async () => {
    const target = "/ip4/127.0.0.1/tcp/1234/p2p/peer-1";
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    const connection = {
      status: "open",
      remotePeer: { toString: () => "peer-1" },
      remoteAddr: { toString: () => target },
    };
    node.getConnections.mockReturnValue([connection]);
    eventHandlers.get("connection:open")?.[0]?.({ detail: connection });
    connection.status = "aborted";
    eventHandlers.get("connection:close")?.[0]?.({ detail: connection });

    try {
      expect(transport.getConnectedPeers()).toEqual([]);
      expect(transport.getPeerConnectionInfo?.()).toEqual([]);
      await transport.connect(target);
      expect(node.dial).toHaveBeenCalledTimes(1);
    } finally {
      await transport.stop();
    }
  });

  it.each([
    "/ip4/127.0.0.1/tcp/1234/p2p/peer-1",
    "/ip4/192.0.2.1/udp/443/webrtc-direct/p2p/relay/p2p-circuit/p2p/peer-1",
  ])(
    "redials when the live peer connection disappears before its close event (%s)",
    async (target) => {
      const transport = createLibp2pMessagingTransport();
      await transport.start();
      const node = await createClipboardNode.mock.results[0].value;
      const connection = {
        status: "open",
        remotePeer: { toString: () => "peer-1" },
        remoteAddr: { toString: () => target },
      };
      node.getConnections.mockReturnValue([connection]);
      eventHandlers.get("connection:open")?.[0]?.({ detail: connection });
      node.getConnections.mockReturnValue([]);

      try {
        expect(transport.getConnectedPeers()).toEqual([]);
        expect(transport.getPeerConnectionInfo?.()).toEqual([]);
        await transport.connect(target);
        expect(node.dial).toHaveBeenCalledTimes(1);
      } finally {
        await transport.stop();
      }
    }
  );

  it("redials a failed direct path while the member remains connected through a relay", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const target = `${relay}/p2p-circuit/webrtc/p2p/peer-1`;
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    const relayed = {
      status: "open",
      remotePeer: { toString: () => "peer-1" },
      remoteAddr: { toString: () => `${relay}/p2p-circuit/p2p/peer-1` },
    };
    const direct = {
      status: "open",
      remotePeer: { toString: () => "peer-1" },
      remoteAddr: { toString: () => target },
    };
    node.getConnections.mockReturnValue([relayed, direct]);
    eventHandlers.get("connection:open")?.[0]?.({ detail: relayed });
    eventHandlers.get("connection:open")?.[0]?.({ detail: direct });
    direct.status = "aborted";
    eventHandlers.get("connection:close")?.[0]?.({ detail: direct });

    try {
      expect(transport.getPeerConnectionInfo?.()).toEqual([
        expect.objectContaining({ hasRelay: true, hasDirect: false }),
      ]);
      await transport.connect(target);
      expect(node.dial).toHaveBeenCalledTimes(1);
    } finally {
      await transport.stop();
    }
  });

  it("does not hide peers connected through a relay circuit", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
    });
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;

    node.getConnections.mockReturnValue([
      {
        remotePeer: { toString: () => "peer-1" },
        remoteAddr: {
          toString: () => `${relay}/p2p-circuit/p2p/peer-1`,
        },
      },
      {
        remotePeer: { toString: () => "relay" },
        remoteAddr: { toString: () => relay },
      },
    ]);

    expect(transport.getConnectedPeers()).toEqual(["peer-1"]);
    expect(transport.getPeerConnectionInfo?.()).toEqual([
      {
        peerId: "peer-1",
        path: "relay",
        hasDirect: false,
        hasRelay: true,
        addrs: [`${relay}/p2p-circuit/p2p/peer-1`],
      },
    ]);
    await transport.stop();
  });

  it("reports direct connection path when a direct connection is active", async () => {
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;

    node.getConnections.mockReturnValue([
      {
        remotePeer: { toString: () => "peer-1" },
        remoteAddr: {
          toString: () => "/ip4/127.0.0.1/tcp/63067/ws/p2p/peer-1",
        },
      },
    ]);

    expect(transport.getPeerConnectionInfo?.()).toEqual([
      {
        peerId: "peer-1",
        path: "direct",
        hasDirect: true,
        hasRelay: false,
        addrs: ["/ip4/127.0.0.1/tcp/63067/ws/p2p/peer-1"],
      },
    ]);
    await transport.stop();
  });

  it("reports WebRTC-over-relay connections as direct", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
    });
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;

    node.getConnections.mockReturnValue([
      {
        remotePeer: { toString: () => "peer-1" },
        remoteAddr: {
          toString: () => `${relay}/p2p-circuit/webrtc/p2p/peer-1`,
        },
      },
    ]);

    expect(transport.getPeerConnectionInfo?.()).toEqual([
      {
        peerId: "peer-1",
        path: "direct",
        hasDirect: true,
        hasRelay: false,
        addrs: [`${relay}/p2p-circuit/webrtc/p2p/peer-1`],
      },
    ]);
    await transport.stop();
  });

  it("exposes current self multiaddrs", async () => {
    const transport = createLibp2pMessagingTransport();
    expect(transport.getSelfMultiaddrs?.()).toEqual([]);

    await transport.start();

    expect(transport.getSelfMultiaddrs?.()).toEqual([
      "/ip4/127.0.0.1/tcp/9/ws/p2p/mock-peer",
    ]);
    await transport.stop();
  });

  it("logs when a relayed peer connection upgrades to direct", async () => {
    const infoSpy = jest.spyOn(console, "info").mockImplementation(() => {});
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    const connectionOpen = eventHandlers.get("connection:open")?.[0];
    expect(typeof connectionOpen).toBe("function");

    const node = await createClipboardNode.mock.results[0].value;
    const relayedAddress =
      "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay/p2p-circuit/p2p/peer-1";
    const directAddress = "/ip4/127.0.0.1/tcp/63067/ws/p2p/peer-1";
    const relay = {
      remotePeer: { toString: () => "peer-1" },
      remoteAddr: { toString: () => relayedAddress },
    };
    const direct = {
      remotePeer: { toString: () => "peer-1" },
      remoteAddr: { toString: () => directAddress },
    };
    node.getConnections.mockReturnValue([relay]);
    connectionOpen({ detail: relay });
    node.getConnections.mockReturnValue([relay, direct]);
    connectionOpen({ detail: direct });

    expect(infoSpy).toHaveBeenCalledWith(
      "Peer connection upgraded from relay to direct",
      expect.objectContaining({
        peerId: "[REDACTED]",
        directAddr: "[REDACTED]",
      })
    );
    expect(transport.getPeerConnectionInfo?.()).toEqual([
      {
        peerId: "peer-1",
        path: "direct",
        hasDirect: true,
        hasRelay: true,
        addrs: [relayedAddress, directAddress],
      },
    ]);
    infoSpy.mockRestore();
    await transport.stop();
  });

  it("dials discovered peers by multiaddr", async () => {
    const transport = createLibp2pMessagingTransport({
      isPeerKnown: async () => true,
    });
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    const discovered = eventHandlers.get("peer:discovery")?.[0];
    expect(typeof discovered).toBe("function");

    discovered({
      detail: {
        id: { toString: () => "peer-1" },
        multiaddrs: ["/ip4/127.0.0.1/tcp/1/ws/p2p/peer-1"],
      },
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(node.dial).toHaveBeenCalledTimes(1);
  });

  it("offers authorized discovery routes to the reconnect owner without an eager dial", async () => {
    const transport = createLibp2pMessagingTransport({
      isPeerKnown: async (peerId) => peerId === "peer-1",
      schedulePeerDiscovery: true,
    });
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    const discovered = eventHandlers.get("peer:discovery")?.[0];
    const offer = jest.fn();
    const unsubscribe = transport.subscribePeerDiscovery?.(offer);
    const address = "/ip4/127.0.0.1/tcp/1/ws/p2p/peer-1";

    discovered?.({
      detail: {
        id: { toString: () => "peer-1" },
        multiaddrs: [address],
      },
    });
    discovered?.({
      detail: {
        id: { toString: () => "unknown" },
        multiaddrs: ["/ip4/127.0.0.1/tcp/1/ws/p2p/unknown"],
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(offer).toHaveBeenCalledWith("peer-1", [address]);
    expect(offer).toHaveBeenCalledTimes(1);
    expect(node.dial).not.toHaveBeenCalled();
    unsubscribe?.();
    await transport.stop();
  });

  it("dials direct discovery targets when an existing peer connection is relay-only", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const transport = createLibp2pMessagingTransport({
      isPeerKnown: async () => true,
    });
    await transport.start();
    const node = await createClipboardNode.mock.results[0].value;
    node.getConnections.mockReturnValue([
      {
        remotePeer: { toString: () => "peer-1" },
        remoteAddr: { toString: () => `${relay}/p2p-circuit/p2p/peer-1` },
        limits: {},
      },
    ]);
    const discovered = eventHandlers.get("peer:discovery")?.[0];
    expect(typeof discovered).toBe("function");

    discovered({
      detail: {
        id: { toString: () => "peer-1" },
        multiaddrs: [
          `${relay}/p2p-circuit/p2p/peer-1`,
          `${relay}/p2p-circuit/webrtc/p2p/peer-1`,
        ],
      },
    });
    await new Promise((resolve) => setImmediate(resolve));

    expect(node.dial).toHaveBeenCalledTimes(1);
    expect(node.dial.mock.calls[0][0].toString()).toBe(
      `${relay}/p2p-circuit/webrtc/p2p/peer-1`
    );
  });

  it("registers only a Signed Peer Record after a relay reservation is live", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    mockSelfMultiaddrs = [`${relay}/p2p-circuit/p2p/mock-peer`];
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
      rendezvousIntervalMs: 60_000,
    });
    await transport.start();
    await new Promise((resolve) => setImmediate(resolve));
    const node = await createClipboardNode.mock.results[0].value;

    expect(mockRegisterOnRendezvous).toHaveBeenCalledWith(
      node,
      relay,
      "clipp",
      Uint8Array.of(1, 2, 3),
      expect.objectContaining({ timeoutMs: 12_000 })
    );
    expect(mockLookupRendezvousPeer).not.toHaveBeenCalled();
    await transport.stop();
  });

  it("imports exact Rendezvous Signed Peer Record bytes without granting membership", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const bytes = Uint8Array.of(9, 8, 7);
    const signedPeerRecordPersistence = {
      load: jest.fn(async () => ({})),
      save: jest.fn(async () => undefined),
      remove: jest.fn(async () => undefined),
    };
    mockLookupRendezvousPeer.mockResolvedValueOnce([
      { peer: "unadmitted", signedPeerRecord: bytes },
    ]);
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
      isPeerKnown: async () => false,
      signedPeerRecordPersistence,
    });
    await transport.start();
    await transport.refreshPeerRecord?.("unadmitted");
    const node = await createClipboardNode.mock.results[0].value;

    expect(signedPeerRecordPersistence.save).toHaveBeenCalledWith(
      "unadmitted",
      bytes
    );
    node.dial.mockClear();
    eventHandlers.get("peer:discovery")?.[0]?.({
      detail: {
        id: { toString: () => "unadmitted" },
        multiaddrs: ["/ip4/192.0.2.1/tcp/9000/p2p/unadmitted"],
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(node.dial).not.toHaveBeenCalled();
    await transport.stop();
  });

  it("does not query Rendezvous for a revoked Device Identity", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
      isPeerRevoked: async () => true,
    });
    await transport.start();

    await expect(transport.refreshPeerRecord?.("revoked")).rejects.toThrow(
      "revoked_peer"
    );
    expect(mockLookupRendezvousPeer).not.toHaveBeenCalled();
    await transport.stop();
  });

  it("explicitly retries relay reservation after dialing configured relays", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
      rendezvousIntervalMs: 60_000,
    });

    await transport.start();

    expect(mockTransportManagerListen).toHaveBeenCalledWith([
      expect.objectContaining({
        toString: expect.any(Function),
      }),
    ]);
    expect(mockTransportManagerListen.mock.calls[0][0].map(String)).toEqual([
      `${relay}/p2p-circuit`,
    ]);
    await transport.stop();
  });

  it("does not retry relay reservation when a circuit self address already exists", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    mockSelfMultiaddrs = [`${relay}/p2p-circuit/p2p/mock-peer`];
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
      rendezvousIntervalMs: 60_000,
    });

    await transport.start();

    expect(mockTransportManagerListen).not.toHaveBeenCalled();
    await transport.stop();
  });

  it("does not register while a relay reservation is unavailable", async () => {
    mockSelfMultiaddrs = [];
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
      rendezvousIntervalMs: 60_000,
    });
    await transport.start();
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockRegisterOnRendezvous).not.toHaveBeenCalled();
    expect(mockUnregisterFromRendezvous).not.toHaveBeenCalled();
    await transport.stop();
  });

  it("reruns rendezvous when self addresses change", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
      rendezvousIntervalMs: 60_000,
    });
    await transport.start();
    await new Promise((resolve) => setImmediate(resolve));
    mockRegisterOnRendezvous.mockClear();
    mockUnregisterFromRendezvous.mockClear();

    mockSelfMultiaddrs = [`${relay}/p2p-circuit/p2p/mock-peer`];
    eventHandlers.get("self:peer:update")?.[0]?.({});
    await new Promise((resolve) => setImmediate(resolve));
    const node = await createClipboardNode.mock.results[0].value;

    expect(mockRegisterOnRendezvous).toHaveBeenCalledWith(
      node,
      relay,
      "clipp",
      Uint8Array.of(1, 2, 3),
      expect.objectContaining({ timeoutMs: 12_000 })
    );
    await transport.stop();
  });

  it("resumes jittered registration refresh after a relay reservation recovers", async () => {
    jest.useFakeTimers();
    const random = jest.spyOn(Math, "random").mockReturnValue(0.5);
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    mockSelfMultiaddrs = [`${relay}/p2p-circuit/p2p/mock-peer`];
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
      rendezvousIntervalMs: 1_000,
      relayReservationRetryMs: 60_000,
    });

    try {
      await transport.start();
      await jest.advanceTimersByTimeAsync(0);
      expect(mockRegisterOnRendezvous).toHaveBeenCalledTimes(1);

      mockSelfMultiaddrs = [];
      await jest.advanceTimersByTimeAsync(1_000);
      expect(mockUnregisterFromRendezvous).toHaveBeenCalledTimes(1);

      mockSelfMultiaddrs = [`${relay}/p2p-circuit/p2p/mock-peer`];
      eventHandlers.get("self:peer:update")?.[0]?.({});
      await jest.advanceTimersByTimeAsync(0);
      expect(mockRegisterOnRendezvous).toHaveBeenCalledTimes(2);

      await jest.advanceTimersByTimeAsync(1_000);
      expect(mockRegisterOnRendezvous).toHaveBeenCalledTimes(3);
    } finally {
      await transport.stop();
      random.mockRestore();
      jest.useRealTimers();
    }
  });

  it("queues a reservation-loss rendezvous pass while registration is in flight", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    mockSelfMultiaddrs = [`${relay}/p2p-circuit/p2p/mock-peer`];
    let finishRegistration!: (registered: boolean) => void;
    mockRegisterOnRendezvous.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishRegistration = resolve;
        })
    );
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
      rendezvousIntervalMs: 60_000,
    });

    await transport.start();
    await new Promise((resolve) => setImmediate(resolve));
    mockSelfMultiaddrs = [];
    eventHandlers.get("self:peer:update")?.[0]?.({});
    finishRegistration(true);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    expect(mockUnregisterFromRendezvous).toHaveBeenCalledWith(
      expect.anything(),
      relay,
      "clipp",
      expect.anything()
    );
    await transport.stop();
  });

  it("starts a fresh relay registration after restart while an old pass is still in flight", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    mockSelfMultiaddrs = [`${relay}/p2p-circuit/p2p/mock-peer`];
    let finishOldRegistration!: (registered: boolean) => void;
    mockRegisterOnRendezvous.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishOldRegistration = resolve;
        })
    );
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
      rendezvousIntervalMs: 60_000,
    });

    await transport.start();
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockRegisterOnRendezvous).toHaveBeenCalledTimes(1);

    await transport.stop();
    await transport.start();
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockRegisterOnRendezvous).toHaveBeenCalledTimes(2);

    finishOldRegistration(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockRegisterOnRendezvous).toHaveBeenCalledTimes(2);
    await transport.stop();
  });

  it("closes only relay-owned connections during relay shutdown", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const node = await createClipboardNode();
    const relayClose = jest.fn(async () => undefined);
    const directClose = jest.fn(async () => undefined);
    const relayConnection = {
      remotePeer: { toString: () => "relay" },
      remoteAddr: { toString: () => relay },
      close: relayClose,
    };
    const directConnection = {
      remotePeer: { toString: () => "relay" },
      remoteAddr: { toString: () => "/ip4/192.0.2.1/tcp/9000/p2p/relay" },
      close: directClose,
    };
    node.dial.mockResolvedValueOnce(relayConnection);
    node.getConnections.mockReturnValueOnce([]);
    node.getConnections.mockReturnValue([relayConnection, directConnection]);
    createClipboardNode.mockResolvedValueOnce(node);
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
    });
    await transport.start();

    await transport.stop();

    expect(relayClose).toHaveBeenCalledTimes(1);
    expect(directClose).not.toHaveBeenCalled();
  });

  it("closes a reservation listener created after shutdown", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    let finishListen!: () => void;
    mockTransportManagerListen.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishListen = resolve;
        })
    );
    const listener = {
      constructor: { name: "CircuitRelayTransportListener" },
      getAddrs: () => [`${relay}/p2p-circuit`],
      close: jest.fn(async () => undefined),
    };
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
    });
    const starting = transport.start();
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockTransportManagerListen).toHaveBeenCalledTimes(1);

    await transport.stop();
    mockTransportManagerGetListeners.mockReturnValue([listener]);
    finishListen();
    await starting;

    expect(listener.close).toHaveBeenCalledTimes(1);
  });

  it("registers once when startup reservation changes self reachability", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    mockTransportManagerListen.mockImplementationOnce(async () => {
      mockSelfMultiaddrs = [`${relay}/p2p-circuit/p2p/mock-peer`];
    });
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
      rendezvousIntervalMs: 60_000,
    });

    await transport.start();
    await new Promise((resolve) => setImmediate(resolve));

    expect(mockRegisterOnRendezvous).toHaveBeenCalledTimes(1);
    await transport.stop();
  });

  it("closes a relay dial that finishes after shutdown", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const node = await createClipboardNode();
    let finishDial!: (connection: any) => void;
    node.dial.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishDial = resolve;
        })
    );
    createClipboardNode.mockResolvedValueOnce(node);
    const transport = createLibp2pMessagingTransport({
      relayAddresses: [relay],
    });
    const starting = transport.start();
    await new Promise((resolve) => setImmediate(resolve));

    await transport.stop();
    const close = jest.fn(async () => undefined);
    finishDial({ close });
    await starting;

    expect(close).toHaveBeenCalledTimes(1);
  });

  it("dispatches inbound messages to protocol handlers", async () => {
    const transport = createLibp2pMessagingTransport();
    await transport.start();

    const received: Array<{ from: string; data: Uint8Array }> = [];
    transport.onMessage(CLIP_PROTOCOL, (from, data) =>
      received.push({ from, data })
    );

    const handler = protocolHandlers.get(CLIP_PROTOCOL);
    expect(typeof handler).toBe("function");

    const frame = encodeLiveClipFrame({
      clip: {
        id: "00000000-0000-4000-8000-000000000001",
        type: "text",
        content: "inbound",
        originPeerId: "12D3KooWJ5oQ9G9kDMwrrzmVWwZnJryHJns8ovH8LYgDgJYJYyXy",
        capturedAt: 1,
        shareExpiresAt: 86_400_001,
      },
    });
    const fakeStream = {
      async *[Symbol.asyncIterator]() {
        yield frame;
      },
    };
    await handler(fakeStream, { remotePeer: { toString: () => "peer-1" } });

    expect(received).toHaveLength(1);
    expect(received[0].from).toBe("peer-1");
    expect(received[0].data).toEqual(frame);
  });

  it("registers the History Request control protocol", async () => {
    const transport = createLibp2pMessagingTransport();
    await transport.start();
    transport.onStream(HISTORY_REQUEST_PROTOCOL, async () => {});

    expect(protocolHandlers.get(HISTORY_REQUEST_PROTOCOL)).toEqual(
      expect.any(Function)
    );
  });

  it("stops an inbound history stream when incremental processing fails", async () => {
    const transport = createLibp2pMessagingTransport({
      isPeerKnown: async () => true,
    });
    await transport.start();
    let producedChunks = 0;
    transport.onStream!(HISTORY_PROTOCOL, async (_from, chunks) => {
      for await (const _chunk of chunks) {
        throw new Error("invalid_history_framing");
      }
    });
    const abort = jest.fn();
    const close = jest.fn(async () => {});
    const handler = protocolHandlers.get(HISTORY_PROTOCOL);

    await handler(
      {
        abort,
        close,
        async *[Symbol.asyncIterator]() {
          producedChunks += 1;
          yield Uint8Array.of(0x80);
          producedChunks += 1;
          yield Uint8Array.of(0x01);
        },
      },
      { remotePeer: { toString: () => "peer-1" } }
    );

    expect(producedChunks).toBe(1);
    expect(abort).toHaveBeenCalledWith(
      expect.objectContaining({ message: "invalid_history_framing" })
    );
    expect(close).toHaveBeenCalled();
  });

  it("enforces one stream owner per protocol", () => {
    const transport = createLibp2pMessagingTransport();
    transport.onStream(HISTORY_PROTOCOL, async () => {});

    expect(() => transport.onStream(HISTORY_PROTOCOL, async () => {})).toThrow(
      "protocol_handler_already_registered"
    );
    expect(() => transport.onMessage(HISTORY_PROTOCOL, () => {})).toThrow(
      "protocol_stream_handler_already_registered"
    );
  });

  it("closes an unauthorised live stream without dispatching it", async () => {
    const transport = createLibp2pMessagingTransport({
      isPeerKnown: async () => false,
    });
    await transport.start();
    const received = jest.fn();
    transport.onMessage(CLIP_PROTOCOL, received);
    const close = jest.fn(async () => {});
    const handler = protocolHandlers.get(CLIP_PROTOCOL);

    await handler(
      {
        close,
        async *[Symbol.asyncIterator]() {
          yield new Uint8Array();
        },
      },
      { remotePeer: { toString: () => "unknown-peer" } }
    );

    expect(close).toHaveBeenCalled();
    expect(received).not.toHaveBeenCalled();
  });

  it("uses the injected progress idle timeout for stalled live streams", async () => {
    jest.useFakeTimers();
    try {
      const transport = createLibp2pMessagingTransport({
        isPeerKnown: async () => true,
        liveClipStreamIdleTimeoutMs: 25,
      });
      await transport.start();
      const received = jest.fn();
      transport.onMessage(CLIP_PROTOCOL, received);
      const close = jest.fn(async () => {});
      const frame = encodeLiveClipFrame({
        clip: {
          id: "00000000-0000-4000-8000-000000000001",
          type: "text",
          content: "inbound",
          originPeerId: "12D3KooWJ5oQ9G9kDMwrrzmVWwZnJryHJns8ovH8LYgDgJYJYyXy",
          capturedAt: 1,
          shareExpiresAt: 86_400_001,
        },
      });
      let readCount = 0;
      const handler = protocolHandlers.get(CLIP_PROTOCOL);
      const handling = handler(
        {
          close,
          [Symbol.asyncIterator]() {
            return {
              next: () => {
                readCount += 1;
                return readCount === 1
                  ? Promise.resolve({ done: false as const, value: frame })
                  : new Promise<IteratorResult<Uint8Array>>(() => {});
              },
              return: async () => ({ done: true as const, value: undefined }),
            };
          },
        },
        { remotePeer: { toString: () => "peer-1" } }
      );

      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(24);
      expect(close).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      await handling;

      expect(close).toHaveBeenCalled();
      expect(received).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not reset the live stream idle timeout for partial-frame chunks", async () => {
    jest.useFakeTimers();
    try {
      const transport = createLibp2pMessagingTransport({
        isPeerKnown: async () => true,
        liveClipStreamIdleTimeoutMs: 25,
      });
      await transport.start();
      const received = jest.fn();
      transport.onMessage(CLIP_PROTOCOL, received);
      const close = jest.fn(async () => {});
      const frame = encodeLiveClipFrame({
        clip: {
          id: "00000000-0000-4000-8000-000000000001",
          type: "text",
          content: "inbound",
          originPeerId: "12D3KooWJ5oQ9G9kDMwrrzmVWwZnJryHJns8ovH8LYgDgJYJYyXy",
          capturedAt: 1,
          shareExpiresAt: 86_400_001,
        },
      });
      let offset = 0;
      const handler = protocolHandlers.get(CLIP_PROTOCOL);
      const handling = handler(
        {
          close,
          [Symbol.asyncIterator]() {
            return {
              next: () => {
                if (offset >= 3)
                  return new Promise<IteratorResult<Uint8Array>>(() => {});
                const value = frame.slice(offset, offset + 1);
                offset += 1;
                return new Promise<IteratorResult<Uint8Array>>((resolve) => {
                  setTimeout(() => resolve({ done: false, value }), offset * 8);
                });
              },
              return: async () => ({ done: true as const, value: undefined }),
            };
          },
        },
        { remotePeer: { toString: () => "peer-1" } }
      );

      await jest.advanceTimersByTimeAsync(25);
      await handling;

      expect(close).toHaveBeenCalled();
      expect(received).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
