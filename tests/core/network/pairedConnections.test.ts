jest.mock("../../../packages/core/network/peerRecords", () => ({
  ...jest.requireActual("../../../packages/core/network/peerRecords"),
  verifiedSignedPeerRecordMultiaddrs: jest.fn(async () => []),
}));
import { verifiedSignedPeerRecordMultiaddrs } from "../../../packages/core/network/peerRecords";
import type { MessagingTransport } from "../../../packages/core/messaging/transport";
import type { PeerConnectionInfo } from "../../../packages/core/messaging/transport";
import {
  createPairedPeerConnectionManager,
  peerConnectionTargets,
} from "../../../packages/core/network/pairedConnections";

function createTransport(
  connectedPeers: string[] = [],
  connectionInfo: PeerConnectionInfo[] = []
): MessagingTransport & {
  connect: jest.Mock<Promise<void>, [string, AbortSignal?]>;
} {
  return {
    start: jest.fn(async () => {}),
    stop: jest.fn(async () => {}),
    send: jest.fn(async () => {}),
    connect: jest
      .fn<Promise<void>, [string, AbortSignal?]>()
      .mockImplementation(async (target) => {
        const peerId = target.split("/p2p/").at(-1)?.split("/")[0] || target;
        if (!connectedPeers.includes(peerId)) connectedPeers.push(peerId);
      }),
    onMessage: jest.fn(),
    onPeerConnected: jest.fn(),
    onPeerDisconnected: jest.fn(),
    onSelfPeerUpdate: jest.fn(),
    getConnectedPeers: jest.fn(() => connectedPeers),
    getPeerConnectionInfo: jest.fn(() => connectionInfo),
  };
}

describe("paired peer connections", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("builds deduped targets from multiaddrs and peer id", () => {
    expect(
      peerConnectionTargets({
        deviceId: "peer-1",
        multiaddr: "/p2p/peer-1",
        multiaddrs: ["/p2p/peer-1", " /ip4/127.0.0.1/tcp/1/ws/p2p/peer-1 "],
      })
    ).toEqual(["/p2p/peer-1", "/ip4/127.0.0.1/tcp/1/ws/p2p/peer-1", "peer-1"]);
  });

  it("connects disconnected paired peers and tries alternate targets", async () => {
    const transport = createTransport(["peer-a"]);
    transport.connect.mockImplementation(async (target) => {
      if (target.includes("bad")) throw new Error("dial_failed");
      const peerId = target.split("/p2p/").at(-1)?.split("/")[0] || target;
      transport.getConnectedPeers().push(peerId);
    });
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => [
        { deviceId: "peer-a", multiaddrs: ["/p2p/peer-a"] },
        {
          deviceId: "peer-b",
          multiaddrs: [
            "/dns4/bad.example/tcp/1234/p2p/peer-b",
            "/dns4/good.example/tcp/1234/p2p/peer-b",
            "/dns4/unused.example/tcp/1234/p2p/peer-b",
          ],
        },
        { deviceId: "peer-c" },
      ],
    });

    await manager.reconnectNow();

    const targets = transport.connect.mock.calls.map(([target]) => target);
    expect(targets).not.toContain("/p2p/peer-a");
    expect(targets).toEqual(
      expect.arrayContaining([
        "/dns4/bad.example/tcp/1234/p2p/peer-b",
        "/dns4/good.example/tcp/1234/p2p/peer-b",
        "peer-c",
      ])
    );
    expect(targets).not.toContain("/dns4/unused.example/tcp/1234/p2p/peer-b");
  });

  it("keeps probing direct targets for relay-only paired peers", async () => {
    const relay = "/ip4/127.0.0.1/tcp/9999/ws/p2p/relay";
    const transport = createTransport(
      ["peer-a"],
      [
        {
          peerId: "peer-a",
          path: "relay",
          hasDirect: false,
          hasRelay: true,
          addrs: [`${relay}/p2p-circuit/p2p/peer-a`],
        },
      ]
    );
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => [
        {
          deviceId: "peer-a",
          multiaddrs: [
            `${relay}/p2p-circuit/p2p/peer-a`,
            "/ip4/192.0.2.1/udp/443/webrtc-direct/p2p/relay/p2p-circuit/p2p/peer-a",
            `${relay}/p2p-circuit/webrtc/p2p/peer-a`,
          ],
        },
      ],
    });

    await manager.reconnectNow();

    expect(transport.connect).toHaveBeenCalledTimes(1);
    expect(transport.connect).toHaveBeenCalledWith(
      `${relay}/p2p-circuit/webrtc/p2p/peer-a`,
      expect.any(AbortSignal),
      "requested"
    );
  });

  it("upgrades relay-only Active Members using their stored Signed Peer Record", async () => {
    const target =
      "/ip4/127.0.0.1/tcp/9/ws/p2p/relay/p2p-circuit/webrtc/p2p/peer-a";
    const transport = createTransport(
      ["peer-a"],
      [
        {
          peerId: "peer-a",
          path: "relay",
          hasDirect: false,
          hasRelay: true,
          addrs: ["/ip4/127.0.0.1/tcp/9/ws/p2p/relay/p2p-circuit/p2p/peer-a"],
        },
      ]
    );
    transport.getSignedPeerRecordFor = jest.fn(async () => Uint8Array.of(1));
    (verifiedSignedPeerRecordMultiaddrs as jest.Mock).mockResolvedValueOnce([
      target,
    ]);
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => [{ deviceId: "peer-a" }],
    });
    await manager.reconnectNow();
    expect(transport.connect).toHaveBeenCalledWith(
      target,
      expect.any(AbortSignal),
      "requested"
    );
  });

  it("continues to another address when a dial resolves without connecting the intended member", async () => {
    const peers: string[] = [];
    const transport = createTransport(peers);
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => [
        {
          deviceId: "peer-1",
          multiaddrs: [
            "/dns4/relay.example/tcp/443/wss/p2p/relay/p2p-circuit",
            "/ip4/192.0.2.1/tcp/1234/p2p/peer-1",
          ],
        },
      ],
    });
    transport.connect.mockImplementation(async (target) => {
      // The first dial succeeds to another peer. Only the fallback reaches the member.
      if (target === "peer-1") peers.push("peer-1");
    });

    await manager.reconnectNow();

    expect(transport.getConnectedPeers()).toContain("peer-1");
    expect(transport.connect).toHaveBeenCalledWith(
      "/dns4/relay.example/tcp/443/wss/p2p/relay/p2p-circuit/p2p/peer-1",
      expect.any(AbortSignal),
      "requested"
    );
  });

  it("retries immediately when relay readiness changes during an offline pass", async () => {
    const target =
      "/ip4/192.0.2.1/udp/443/webrtc-direct/p2p/relay/p2p-circuit/p2p/peer-1";
    const transport = createTransport();
    let completeOfflineDial!: () => void;
    const offlineDialStarted = new Promise<void>((started) => {
      transport.connect.mockImplementationOnce(async () => {
        started();
        await new Promise<void>((done) => (completeOfflineDial = done));
        throw new Error("no_eligible_address");
      });
    });
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => [
        { deviceId: "peer-1", multiaddrs: [target] },
      ],
    });

    try {
      manager.start();
      await offlineDialStarted;
      const afterReady = manager.reconnectNow();
      void manager.reconnectNow();
      expect(transport.connect).toHaveBeenCalledTimes(1);
      completeOfflineDial();
      await afterReady;
      expect(transport.connect.mock.calls.map(([value]) => value)).toEqual([
        target,
        target,
      ]);
      expect(transport.getConnectedPeers()).toEqual(["peer-1"]);
    } finally {
      await manager.stop();
    }
  });

  it("reconnects promptly when the transport reports actual reachability loss", async () => {
    jest.useFakeTimers();
    const transport = createTransport();
    let notifyReachability: ((peerId: string) => void) | undefined;
    transport.subscribePeerReachability = (listener) => {
      notifyReachability = listener;
      return () => {
        notifyReachability = undefined;
      };
    };
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => [{ deviceId: "peer-1" }],
    });

    manager.start();
    await jest.advanceTimersByTimeAsync(0);
    expect(transport.connect).toHaveBeenCalledTimes(1);

    transport.getConnectedPeers().splice(0);
    notifyReachability?.("peer-1");
    await jest.advanceTimersByTimeAsync(0);
    expect(transport.getConnectedPeers()).toEqual(["peer-1"]);
    expect(transport.connect).toHaveBeenCalledTimes(2);

    await manager.stop();
    transport.getConnectedPeers().splice(0);
    notifyReachability?.("peer-1");
    await jest.advanceTimersByTimeAsync(1000);
    expect(transport.connect).toHaveBeenCalledTimes(2);
  });

  it("backs off exact lookups and dials independently for an unreachable member", async () => {
    jest.useFakeTimers({ now: 0 });
    const random = jest.spyOn(Math, "random").mockReturnValue(0.5);
    const transport = createTransport(["healthy"]);
    const attemptedAt: number[] = [];
    transport.connect.mockImplementation(async (peerId) => {
      expect(peerId).toBe("offline");
      attemptedAt.push(Date.now());
      throw new Error("offline");
    });
    const lookups: string[] = [];
    transport.refreshPeerRecord = async (peerId) => {
      lookups.push(peerId);
    };
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => [
        { deviceId: "offline" },
        { deviceId: "healthy" },
      ],
    });

    try {
      manager.start();
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(attemptedAt).toEqual(
        [0, 5, 20, 50, 110, 410, 1310, 2210, 3110].map((value) => value * 1000)
      );
      expect(lookups).toEqual(Array(9).fill("offline"));
      expect(transport.getConnectedPeers()).toEqual(["healthy"]);
    } finally {
      await manager.stop();
      random.mockRestore();
    }
  });

  it("leaves a working Relayed Connection in place while direct probes back off and later upgrade", async () => {
    jest.useFakeTimers({ now: 0 });
    const random = jest.spyOn(Math, "random").mockReturnValue(0.5);
    const connectionInfo: PeerConnectionInfo[] = [
      {
        peerId: "relay-only",
        path: "relay",
        hasDirect: false,
        hasRelay: true,
        addrs: [],
      },
    ];
    const transport = createTransport(["relay-only", "direct"], connectionInfo);
    transport.refreshPeerRecord = jest.fn(async () => {});
    const direct = "/ip4/192.0.2.1/tcp/1234/p2p/relay-only";
    transport.connect
      .mockImplementationOnce(async () => {
        throw new Error("direct_probe_failed");
      })
      .mockImplementationOnce(async () => {
        connectionInfo[0] = {
          ...connectionInfo[0],
          path: "direct",
          hasDirect: true,
          addrs: [direct],
        };
      });
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => [
        { deviceId: "relay-only", multiaddrs: [direct] },
        { deviceId: "direct" },
      ],
    });

    try {
      manager.start();
      await manager.reconnectNow();
      expect(transport.getConnectedPeers()).toEqual(["relay-only", "direct"]);
      expect(transport.connect).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(4999);
      expect(transport.connect).toHaveBeenCalledTimes(1);
      manager.setActivity("quiet");
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(transport.connect).toHaveBeenCalledTimes(1);

      manager.setActivity("active");
      await jest.advanceTimersByTimeAsync(0);
      expect(transport.connect.mock.calls.map(([target]) => target)).toEqual([
        direct,
        direct,
      ]);
      expect(transport.getPeerConnectionInfo?.()[0].hasDirect).toBe(true);
      expect(transport.refreshPeerRecord).not.toHaveBeenCalled();
    } finally {
      await manager.stop();
      random.mockRestore();
    }
  });

  it("coalesces return from suspend and a new usable relay route after an outstanding dial", async () => {
    jest.useFakeTimers({ now: 0 });
    const transport = createTransport();
    let completeDial!: () => void;
    let dialSignal: AbortSignal | undefined;
    transport.connect.mockImplementationOnce(async (_target, signal) => {
      dialSignal = signal;
      await new Promise<void>((resolve) => {
        completeDial = resolve;
      });
      throw new Error("old_route_unavailable");
    });
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => [{ deviceId: "member" }],
    });

    try {
      manager.start();
      await jest.advanceTimersByTimeAsync(0);
      manager.setActivity("suspended");
      expect(dialSignal?.aborted).toBe(true);
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(transport.connect).toHaveBeenCalledTimes(1);

      manager.setActivity("quiet");
      manager.setUsableRelayRoutes(["relay"]);
      manager.setUsableRelayRoutes(["relay"]);
      await jest.advanceTimersByTimeAsync(0);
      completeDial();
      await jest.advanceTimersByTimeAsync(0);
      expect(transport.connect).toHaveBeenCalledTimes(2);
      expect(transport.getConnectedPeers()).toEqual(["member"]);
    } finally {
      await manager.stop();
    }
  });

  it("cancels pending attempts and alternate addresses when a Device Membership ends", async () => {
    jest.useFakeTimers({ now: 0 });
    const transport = createTransport();
    let completeDial!: () => void;
    let dialSignal: AbortSignal | undefined;
    transport.connect.mockImplementationOnce(async (_target, signal) => {
      dialSignal = signal;
      await new Promise<void>((resolve) => {
        completeDial = resolve;
      });
      throw new Error("late_dial_failure");
    });
    let membershipChanged: (() => void) | undefined;
    let peers = [
      {
        deviceId: "revoked",
        multiaddrs: [
          "/ip4/192.0.2.1/tcp/1234/p2p/revoked",
          "/ip4/192.0.2.2/tcp/1234/p2p/revoked",
        ],
      },
    ];
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => peers,
      onMembershipChanged: (listener) => {
        membershipChanged = listener;
        return () => {
          membershipChanged = undefined;
        };
      },
    });

    try {
      manager.start();
      await jest.advanceTimersByTimeAsync(0);
      peers = [];
      membershipChanged?.();
      await jest.advanceTimersByTimeAsync(0);
      expect(dialSignal?.aborted).toBe(true);
      completeDial();
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(transport.connect).toHaveBeenCalledTimes(1);
      expect(transport.getConnectedPeers()).toEqual([]);
    } finally {
      await manager.stop();
    }
  });

  it("lets a newly discovered route advance a retry without bypassing backoff on repeat broadcasts", async () => {
    jest.useFakeTimers({ now: 0 });
    const transport = createTransport();
    let discover: ((peerId: string, targets: string[]) => void) | undefined;
    transport.subscribePeerDiscovery = (listener) => {
      discover = listener;
      return () => {
        discover = undefined;
      };
    };
    const target = "/ip4/192.0.2.2/tcp/1234/p2p/member";
    transport.connect.mockImplementation(async () => {
      throw new Error("offline");
    });
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => [{ deviceId: "member" }],
    });

    try {
      manager.start();
      await jest.advanceTimersByTimeAsync(0);
      expect(transport.connect).toHaveBeenCalledTimes(1);

      discover?.("member", [target]);
      await jest.advanceTimersByTimeAsync(0);
      expect(transport.connect.mock.calls.map(([value]) => value)).toEqual([
        "member",
        target,
        "member",
      ]);

      const alternate = "/ip4/192.0.2.3/tcp/1234/p2p/member";
      discover?.("member", [alternate]);
      await jest.advanceTimersByTimeAsync(0);
      expect(transport.connect).toHaveBeenCalledWith(
        alternate,
        expect.any(AbortSignal),
        "discovery"
      );
      transport.connect.mockClear();

      discover?.("member", [target]);
      discover?.("member", [alternate]);
      discover?.("member", [target]);
      await jest.advanceTimersByTimeAsync(1000);
      expect(transport.connect).not.toHaveBeenCalled();
    } finally {
      await manager.stop();
    }
  });

  it("shutdown waits for an active reconnect pass and cancels alternate dials", async () => {
    const transport = createTransport();
    let releaseDial!: () => void;
    let markDialStarted!: () => void;
    const dialStarted = new Promise<void>((resolve) => {
      markDialStarted = resolve;
    });
    const dialGate = new Promise<void>((resolve) => {
      releaseDial = resolve;
    });
    transport.connect.mockImplementationOnce(async () => {
      markDialStarted();
      await dialGate;
      throw new Error("transport_stopped");
    });
    const manager = createPairedPeerConnectionManager({
      transport,
      getPairedPeers: async () => [
        {
          deviceId: "peer-1",
          multiaddrs: [
            "/ip4/127.0.0.1/tcp/1/p2p/peer-1",
            "/ip4/127.0.0.1/tcp/2/p2p/peer-1",
          ],
        },
      ],
    });
    manager.start();
    await dialStarted;
    let stopped = false;
    const stopping = Promise.resolve(manager.stop()).then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);

    releaseDial();
    await stopping;
    expect(transport.connect).toHaveBeenCalledTimes(1);
  });
});
