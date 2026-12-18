import * as log from "../../../packages/core/logger";
import { createTroubleshootingLogStore } from "../../../packages/core/runtime/troubleshootingLogs";
import { RelayAccessError } from "../../../packages/core/network/managedRelayTokens";
jest.mock(
  "@multiformats/multiaddr",
  () => ({
    multiaddr: (address: string) => {
      if (!address.startsWith("/")) throw new Error("invalid multiaddr");
      return { toString: () => address };
    },
  }),
  { virtual: true }
);

import {
  normalizeRelayConfigurations,
  loadManagedRelayConfigurations,
  saveManagedRelayConfigurations,
  normalizeDiscoveryResponse,
  normalizeRelayAuthResponse,
} from "../../../packages/core/network/managedRelays";

describe("managed relay configuration", () => {
  it("canonicalizes discovery URLs and rejects duplicate endpoints", () => {
    expect(() =>
      normalizeRelayConfigurations([
        {
          key: "one",
          name: "First",
          kind: "managed",
          discoveryUrl: "https://EXAMPLE.com:443/v1/relay",
        },
        {
          key: "two",
          name: "Second",
          kind: "managed",
          discoveryUrl: "https://example.com/v1/relay",
        },
      ])
    ).toThrow(/duplicate discovery/i);
  });
});

import {
  ManagedRelayController,
  type ManagedRelayAdapter,
  RelayOperationError,
} from "../../../packages/core/network/managedRelays";

const peer = "12D3KooWGVgpvsG4YReZDibWrpQvVVWxh2njEoR4dvrmHPp3tDex";
const address = `/dns4/relay.example/tcp/443/wss/p2p/${peer}`;

function adapterHarness() {
  const calls: string[] = [];
  const connection = {
    verifiedPeerId: peer,
    address,
    close: jest.fn(async () => {
      calls.push("close");
    }),
  };
  const adapter: ManagedRelayAdapter = {
    accessToken: jest.fn(async () => {
      calls.push("token");
      return "secret";
    }),
    discover: jest.fn(async () => {
      calls.push("discover");
      return {
        version: 1 as const,
        relay: { peerId: peer, addresses: [address] },
        validUntil: Date.now() + 30_000,
      };
    }),
    supportsAddress: () => true,
    dial: jest.fn(async () => {
      calls.push("dial");
      return connection;
    }),
    authenticate: jest.fn(async () => {
      calls.push("auth");
      return {
        sessionExpiresAt: Date.now() + 60_000,
        renewAfterMillis: 40_000,
      };
    }),
    reserve: jest.fn(async () => {
      calls.push("reserve");
      return {
        release: jest.fn(async () => {
          calls.push("release");
        }),
      };
    }),
    register: jest.fn(async () => {
      calls.push("register");
    }),
    unregister: jest.fn(async () => {
      calls.push("unregister");
    }),
    signedPeerRecord: jest.fn(async () => Uint8Array.of(1, 2, 3)),
    eraseCredentials: jest.fn(async () => {
      calls.push("erase");
    }),
    interactiveLogin: jest.fn(async () => {
      calls.push("login");
    }),
    openAccount: jest.fn(async () => {
      calls.push("account");
    }),
  };
  return { adapter, calls, connection };
}

describe("managed relay controller", () => {
  it("does not report an expired Rendezvous registration ready after suspension", async () => {
    jest.useFakeTimers();
    const { adapter, connection } = adapterHarness();
    const configuration = {
      key: "lease",
      name: "Lease",
      kind: "managed" as const,
      discoveryUrl: "https://relay.example/v1/relay",
    };
    Object.assign(connection, { registrationExpiresAt: Date.now() + 5_000 });
    const controller = new ManagedRelayController(adapter);
    try {
      await controller.setConfigurations([configuration]);
      expect(controller.states()[0].status).toBe("ready");
      controller.setActivity("suspended");
      jest.setSystemTime(Date.now() + 10_000);
      controller.setActivity("quiet");
      expect(controller.states()[0]).toMatchObject({
        status: "degraded",
        reason: "rendezvous_registration_expired",
      });
      Object.assign(connection, { registrationExpiresAt: Date.now() + 5_000 });
      expect(controller.states()[0].status).toBe("ready");
    } finally {
      await controller.stop();
      jest.useRealTimers();
    }
  });

  it("retries an interrupted sign-in enrollment without reopening the browser", async () => {
    jest.useFakeTimers();
    const { adapter } = adapterHarness();
    const getToken = jest
      .fn(async (): Promise<string | null> => "same-grant-access")
      .mockResolvedValueOnce(null);
    adapter.accessToken = getToken;
    const authorize = jest.fn(async () => {
      throw new RelayAccessError("refresh_outcome_pending");
    });
    adapter.interactiveLogin = authorize;
    const controller = new ManagedRelayController(adapter, () => 0);
    try {
      await controller.setConfigurations([
        {
          key: "a",
          name: "Alpha",
          kind: "managed",
          discoveryUrl: "https://relay.example/v1/relay",
        },
      ]);
      expect(controller.states()[0].status).toBe("login_needed");
      await expect(controller.requestLogin("a")).resolves.toMatchObject({
        status: "retrying",
        reason: "refresh_outcome_pending",
      });
      await jest.advanceTimersByTimeAsync(1_000);
      expect(controller.states()[0].status).toBe("ready");
      expect(authorize).toHaveBeenCalledTimes(1);
    } finally {
      await controller.stop();
      jest.useRealTimers();
    }
  });

  it("establishes a managed relay only after verified dial and authentication", async () => {
    const { adapter, calls } = adapterHarness();
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([
      {
        key: "a",
        name: "Alpha",
        kind: "managed",
        discoveryUrl: "https://relay.example/v1/relay",
      },
    ]);
    expect(controller.states()).toEqual([
      expect.objectContaining({ key: "a", status: "ready", peerId: peer }),
    ]);
    expect(calls.slice(0, 6)).toEqual([
      "token",
      "discover",
      "dial",
      "auth",
      "reserve",
      "register",
    ]);
    await controller.stop();
  });
});

describe("managed relay discovery clock difference", () => {
  it.each([
    { lifetime: 60_194, accepted: true },
    { lifetime: 65_000, accepted: true },
    { lifetime: 65_001, accepted: false },
    { lifetime: 0, accepted: false },
  ])(
    "validates a $lifetime ms remaining lifetime",
    async ({ lifetime, accepted }) => {
      const { adapter, calls } = adapterHarness();
      const now = Date.now();
      adapter.discover = jest.fn(async () =>
        normalizeDiscoveryResponse({
          version: 1,
          relay: { peerId: peer, addresses: [address] },
          validUntil: new Date(now + lifetime).toISOString(),
        })
      );
      const controller = new ManagedRelayController(
        adapter,
        () => 0,
        () => now
      );
      try {
        await controller.setConfigurations([
          {
            key: "clock-probe",
            name: "Clock probe",
            kind: "managed",
            discoveryUrl: "https://relay.example/v1/relay",
          },
        ]);
        if (accepted) {
          expect(controller.states()[0].status).toBe("ready");
          expect(calls).toContain("auth");
        } else {
          expect(controller.states()[0].reason).toBe("invalid_discovery");
          expect(calls).not.toContain("dial");
        }
      } finally {
        await controller.stop();
      }
    }
  );

  it("refreshes a clock-ahead discovery document within one local minute", async () => {
    jest.useFakeTimers();
    const { adapter } = adapterHarness();
    adapter.discover = jest.fn(async () =>
      normalizeDiscoveryResponse({
        version: 1,
        relay: { peerId: peer, addresses: [address] },
        validUntil: new Date(Date.now() + 60_194).toISOString(),
      })
    );
    const controller = new ManagedRelayController(adapter);
    try {
      await controller.setConfigurations([
        {
          key: "clock-probe",
          name: "Clock probe",
          kind: "managed",
          discoveryUrl: "https://relay.example/v1/relay",
        },
      ]);
      expect(controller.states()[0].status).toBe("ready");
      await jest.advanceTimersByTimeAsync(59_999);
      expect(adapter.discover).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      expect(adapter.discover).toHaveBeenCalledTimes(2);
    } finally {
      await controller.stop();
      jest.useRealTimers();
    }
  });
});

describe("managed relay adapter conformance", () => {
  const config = {
    key: "a",
    name: "Alpha",
    kind: "managed" as const,
    discoveryUrl: "https://relay.example/v1/relay",
  };

  it("rejects mixed and duplicate explicit configurations", () => {
    expect(() =>
      normalizeRelayConfigurations([{ ...config, addresses: [address] }])
    ).toThrow(/mixed/i);
    expect(() =>
      normalizeRelayConfigurations([
        {
          key: "a",
          name: "A",
          kind: "explicit",
          peerId: peer,
          addresses: [address],
        },
        {
          key: "b",
          name: "B",
          kind: "explicit",
          peerId: peer,
          addresses: [address],
        },
      ])
    ).toThrow(/duplicate explicit/i);
  });

  it("rejects wrong verified Peer ID before authentication and closes the candidate", async () => {
    const { adapter } = adapterHarness();
    const wrong = {
      verifiedPeerId: "wrong",
      close: jest.fn(async () => undefined),
    };
    adapter.dial = jest.fn(async () => wrong);
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([config]);
    expect(adapter.authenticate).not.toHaveBeenCalled();
    expect(wrong.close).toHaveBeenCalledTimes(1);
    expect(controller.states()[0].status).toBe("retrying");
    await controller.stop();
  });

  it("keeps the reservation and repairs Rendezvous after registration failure", async () => {
    const { adapter, connection } = adapterHarness();
    const register = adapter.register as jest.Mock;
    register.mockRejectedValueOnce(new Error("rv_down"));
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([config]);
    expect(controller.states()[0].status).toBe("degraded");
    expect(connection.close).not.toHaveBeenCalled();
    await controller.retry("a");
    expect(controller.states()[0].status).toBe("degraded");
    await controller.stop();
  });

  it("only falls back to Rendezvous v1 when v2 negotiation is unsupported", async () => {
    const { adapter } = adapterHarness();
    const register = adapter.register as jest.Mock;
    register.mockRejectedValueOnce(new Error("unsupported_protocol"));
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([config]);
    expect(register).toHaveBeenCalledTimes(1);
    expect(controller.states()[0].status).toBe("degraded");
    await controller.stop();
  });

  it("keeps credentials on refusal and honors a longer retry hint even for manual retry", async () => {
    const { adapter } = adapterHarness();
    adapter.authenticate = jest.fn(async () => {
      throw new RelayOperationError("quota_exhausted", 600_000);
    });
    let now = 1_000_000;
    adapter.discover = jest.fn(async () => ({
      version: 1 as const,
      relay: { peerId: peer, addresses: [address] },
      validUntil: now + 30_000,
    }));
    const controller = new ManagedRelayController(
      adapter,
      () => 0,
      () => now
    );
    const logs = createTroubleshootingLogStore({
      runtime: "electron",
      version: "1.2.3",
      sources: ["main"],
      persistence: { read: async () => undefined, write: async () => {} },
    });
    const detach = log.setTroubleshootingLogSink((event) =>
      logs.append("main", [event])
    );
    try {
      await controller.setConfigurations([config]);
      expect(controller.states()[0]).toEqual(
        expect.objectContaining({ status: "refused", retryAt: now + 600_000 })
      );
      await controller.retry("a");
      expect(adapter.authenticate).toHaveBeenCalledTimes(1);
      now += 600_000;
      await controller.retry("a");
      expect(adapter.authenticate).toHaveBeenCalledTimes(2);
      expect(adapter.eraseCredentials).not.toHaveBeenCalled();
      const report = await logs.exportReport();
      expect(report).toMatch(
        /Relay retry scheduled .*"networkTrigger":"relay-retry".*"waitMs":600000/
      );
      expect(report).toMatch(
        /Network work deferred .*"networkTrigger":"requested".*"networkOutcome":"backoff".*"waitMs":600000/
      );
      expect(report).not.toMatch(/relay\.example|secret/);
    } finally {
      await controller.stop();
      detach();
    }
  });
});

describe("independent relay ownership", () => {
  const a = {
    key: "a",
    name: "A",
    kind: "managed" as const,
    discoveryUrl: "https://a.example/v1/relay",
  };
  const b = {
    key: "b",
    name: "B",
    kind: "managed" as const,
    discoveryUrl: "https://b.example/v1/relay",
  };

  it("flags same-Peer-ID discovery conflict without giving the second endpoint a token to authenticate", async () => {
    const { adapter } = adapterHarness();
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([a]);
    await controller.setConfigurations([a, b]);
    expect(controller.states().map((state) => state.status)).toEqual([
      "ready",
      "conflict",
    ]);
    expect(adapter.authenticate).toHaveBeenCalledTimes(1);
    await controller.stop();
  });

  it("preserves the owned connection across metadata and address edits, then removes only that relay", async () => {
    const { adapter, connection } = adapterHarness();
    const controller = new ManagedRelayController(adapter);
    const explicit = {
      key: "a",
      name: "Old",
      kind: "explicit" as const,
      peerId: peer,
      addresses: [address],
    };
    await controller.setConfigurations([explicit]);
    await controller.setConfigurations([
      {
        ...explicit,
        name: "New",
        addresses: [address, `/dns4/new.example/tcp/443/wss/p2p/${peer}`],
      },
    ]);
    expect(adapter.dial).toHaveBeenCalledTimes(1);
    expect(connection.close).not.toHaveBeenCalled();
    expect(controller.states()[0]).toEqual(
      expect.objectContaining({ name: "New", status: "ready" })
    );
    await controller.setConfigurations([]);
    expect(connection.close).toHaveBeenCalledTimes(1);
    expect(adapter.eraseCredentials).not.toHaveBeenCalled();
    await controller.stop();
  });

  it("starts empty and never starts interactive login or imports legacy addresses", async () => {
    const { adapter } = adapterHarness();
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([]);
    expect(controller.states()).toEqual([]);
    expect(adapter.dial).not.toHaveBeenCalled();
    expect(adapter.interactiveLogin).not.toHaveBeenCalled();
    await controller.stop();
  });

  it("caps active setup at four and closes a late losing dial candidate", async () => {
    const { adapter } = adapterHarness();
    let active = 0;
    let maximum = 0;
    const releases: Array<() => void> = [];
    adapter.dial = jest.fn(async (addr: string) => {
      active++;
      maximum = Math.max(maximum, active);
      await new Promise<void>((resolve) => releases.push(resolve));
      active--;
      return {
        verifiedPeerId: addr.split("/p2p/").pop()!,
        close: jest.fn(async () => undefined),
      };
    });
    const configs = Array.from({ length: 5 }, (_, index) => ({
      key: `${index}`,
      name: `${index}`,
      kind: "explicit" as const,
      peerId: `peer-${index}`,
      addresses: [`/dns4/${index}.example/tcp/443/wss/p2p/peer-${index}`],
    }));
    const controller = new ManagedRelayController(adapter);
    const starting = controller.setConfigurations(configs);
    await new Promise((resolve) => setImmediate(resolve));
    expect(maximum).toBe(4);
    releases.splice(0).forEach((release) => release());
    await new Promise((resolve) => setImmediate(resolve));
    releases.splice(0).forEach((release) => release());
    await starting;
    expect(controller.states().every((state) => state.status === "ready")).toBe(
      true
    );
    await controller.stop();
  });
});

describe("three-relay adapter scenario", () => {
  const relayA = {
    key: "a",
    name: "Account A",
    kind: "managed" as const,
    discoveryUrl: "https://a.example/v1/relay",
  };
  const relayB = {
    key: "b",
    name: "Account B",
    kind: "managed" as const,
    discoveryUrl: "https://b.example/v1/relay",
  };
  const relayC = {
    key: "c",
    name: "Community",
    kind: "explicit" as const,
    peerId: "peer-c",
    addresses: ["/dns4/c.example/tcp/443/wss/p2p/peer-c"],
  };

  it("keeps two managed relays, an explicit relay and a direct peer independent through failure and edit", async () => {
    const events: string[] = [];
    const directPeer = { close: jest.fn(async () => undefined) };
    const connections = new Map<
      string,
      { verifiedPeerId: string; close: jest.Mock }
    >();
    const adapter: ManagedRelayAdapter = {
      accessToken: jest.fn(async (url) => `token:${url}`),
      discover: jest.fn(async (url) => {
        const host = new URL(url).hostname;
        return {
          version: 1 as const,
          relay: {
            peerId: host,
            addresses: [`/dns4/${host}/tcp/443/wss/p2p/${host}`],
          },
          validUntil: Date.now() + 30_000,
        };
      }),
      supportsAddress: () => true,
      dial: jest.fn(async (addr) => {
        const verifiedPeerId = addr.split("/p2p/").pop()!;
        const connection = {
          verifiedPeerId,
          close: jest.fn(async () => {
            events.push(`close:${verifiedPeerId}`);
          }),
        };
        connections.set(verifiedPeerId, connection);
        return connection;
      }),
      authenticate: jest.fn(async (connection, token) => {
        events.push(`auth:${connection.verifiedPeerId}:${token}`);
        return {
          sessionExpiresAt: Date.now() + 60_000,
          renewAfterMillis: 40_000,
        };
      }),
      reserve: jest.fn(async (connection) => {
        events.push(`reserve:${connection.verifiedPeerId}`);
        return {
          release: async () => {
            events.push(`release:${connection.verifiedPeerId}`);
          },
        };
      }),
      register: jest.fn(async (connection) => {
        events.push(`register:${connection.verifiedPeerId}`);
      }),
      signedPeerRecord: jest.fn(async () => Uint8Array.of(9)),
      unregister: jest.fn(async () => undefined),
      eraseCredentials: jest.fn(async (url) => {
        events.push(`erase:${url}`);
      }),
      interactiveLogin: jest.fn(async () => undefined),
      openAccount: jest.fn(async () => undefined),
    };
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([relayA, relayB, relayC]);
    expect(controller.states().map((state) => state.status)).toEqual([
      "ready",
      "ready",
      "ready",
    ]);
    expect(
      events.indexOf("auth:a.example:token:https://a.example/v1/relay")
    ).toBeLessThan(events.indexOf("reserve:a.example"));
    expect(
      events.indexOf("auth:b.example:token:https://b.example/v1/relay")
    ).toBeLessThan(events.indexOf("reserve:b.example"));
    expect(events).not.toContain(
      "auth:peer-c:token:https://a.example/v1/relay"
    );
    await controller.connectionLost("a", connections.get("a.example"));
    expect(controller.states().map((state) => state.status)).toEqual([
      "retrying",
      "ready",
      "ready",
    ]);
    expect(connections.get("b.example")!.close).not.toHaveBeenCalled();
    expect(connections.get("peer-c")!.close).not.toHaveBeenCalled();
    await controller.setConfigurations([
      { ...relayA, discoveryUrl: "https://a-new.example/v1/relay" },
      relayB,
      relayC,
    ]);
    expect(controller.states().map((state) => state.status)).toEqual([
      "ready",
      "ready",
      "ready",
    ]);
    expect(events).toContain("erase:https://a.example/v1/relay");
    expect(connections.get("b.example")!.close).not.toHaveBeenCalled();
    expect(directPeer.close).not.toHaveBeenCalled();
    await controller.stop();
  });

  it("closes a timed-out late dial after a later address succeeds", async () => {
    jest.useFakeTimers();
    const { adapter } = adapterHarness();
    const slow = {
      verifiedPeerId: peer,
      close: jest.fn(async () => undefined),
    };
    const fast = {
      verifiedPeerId: peer,
      close: jest.fn(async () => undefined),
    };
    let releaseSlow: (() => void) | undefined;
    adapter.dial = jest.fn((addr: string) =>
      addr.includes("slow")
        ? new Promise((resolve) => {
            releaseSlow = () => resolve(slow);
          })
        : Promise.resolve(fast)
    );
    const controller = new ManagedRelayController(adapter);
    const starting = controller.setConfigurations([
      {
        key: "x",
        name: "X",
        kind: "explicit",
        peerId: peer,
        addresses: [
          `/dns4/slow.example/tcp/443/wss/p2p/${peer}`,
          `/dns4/fast.example/tcp/443/wss/p2p/${peer}`,
        ],
      },
    ]);
    await jest.advanceTimersByTimeAsync(20_000);
    await starting;
    expect(controller.states()[0].status).toBe("ready");
    releaseSlow?.();
    await jest.advanceTimersByTimeAsync(0);
    expect(slow.close).toHaveBeenCalledTimes(1);
    expect(fast.close).not.toHaveBeenCalled();
    await controller.stop();
    jest.useRealTimers();
  });
});

describe("signed reachability route selection", () => {
  it("keeps direct routes and ignores unconfigured relays without changing the input", async () => {
    const { adapter } = adapterHarness();
    const controller = new ManagedRelayController(adapter);
    const direct = "/dns4/device.example/tcp/443/wss/p2p/device";
    const allowed = `${address}/p2p-circuit/p2p/device`;
    const unknown =
      "/dns4/other.example/tcp/443/wss/p2p/other-relay/p2p-circuit/p2p/device";
    const signedAddresses = [direct, allowed, unknown];
    expect(controller.eligibleDialAddresses(signedAddresses)).toEqual([direct]);
    await controller.setConfigurations([
      {
        key: "a",
        name: "A",
        kind: "explicit",
        peerId: peer,
        addresses: [address],
      },
    ]);
    expect(controller.eligibleDialAddresses(signedAddresses)).toEqual([
      direct,
      allowed,
    ]);
    expect(signedAddresses).toEqual([direct, allowed, unknown]);
    await controller.stop();
  });
});

describe("timing and credential actions", () => {
  const config = {
    key: "a",
    name: "A",
    kind: "managed" as const,
    discoveryUrl: "https://a.example/v1/relay",
  };

  it("bounds discovery by ten seconds even if the adapter never completes", async () => {
    jest.useFakeTimers();
    try {
      const { adapter } = adapterHarness();
      adapter.discover = jest.fn(() => new Promise(() => undefined));
      const controller = new ManagedRelayController(adapter, () => 0);
      const starting = controller.setConfigurations([config]);
      await jest.advanceTimersByTimeAsync(10_000);
      await starting;
      expect(controller.states()[0]).toEqual(
        expect.objectContaining({
          status: "retrying",
          reason: "deadline_exceeded",
        })
      );
      await controller.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it("refreshes discovery after its validity expires", async () => {
    const { adapter, connection } = adapterHarness();
    let now = 1_000_000;
    adapter.discover = jest.fn(async () => ({
      version: 1 as const,
      relay: { peerId: peer, addresses: [address] },
      validUntil: now + 30_000,
    }));
    const controller = new ManagedRelayController(
      adapter,
      () => 0,
      () => now
    );
    await controller.setConfigurations([config]);
    now += 31_000;
    await controller.connectionLost("a", connection);
    now += 1_000;
    await controller.retry("a");
    expect(adapter.discover).toHaveBeenCalledTimes(2);
    await controller.stop();
  });

  it("single-flights concurrent refresh and opens login only after an explicit action", async () => {
    const { adapter } = adapterHarness();
    let resolveToken: ((token: string) => void) | undefined;
    const access = adapter.accessToken as jest.Mock;
    access
      .mockImplementationOnce(async () => "initial")
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            resolveToken = resolve;
          })
      );
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([config]);
    const first = controller.refreshSession("a");
    const second = controller.refreshSession("a");
    await Promise.resolve();
    expect(access).toHaveBeenCalledTimes(2);
    expect(adapter.interactiveLogin).not.toHaveBeenCalled();
    resolveToken?.("renewed");
    await Promise.all([first, second]);
    expect(adapter.authenticate).toHaveBeenCalledTimes(2);
    await controller.manageAccount("a");
    expect(adapter.openAccount).toHaveBeenCalledWith(config.discoveryUrl);
    expect(adapter.interactiveLogin).not.toHaveBeenCalled();
    await controller.stop();
  });
});

describe("bounded address attempts", () => {
  it("reaches a later address after the preferred dial deadline", async () => {
    jest.useFakeTimers();
    try {
      const { adapter } = adapterHarness();
      adapter.dial = jest.fn((addr: string) =>
        addr.includes("slow")
          ? new Promise(() => undefined)
          : Promise.resolve({
              verifiedPeerId: peer,
              close: jest.fn(async () => undefined),
            })
      );
      const controller = new ManagedRelayController(adapter);
      const starting = controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "explicit",
          peerId: peer,
          addresses: [
            `/dns4/slow.example/tcp/443/wss/p2p/${peer}`,
            `/dns4/fast.example/tcp/443/wss/p2p/${peer}`,
          ],
        },
      ]);
      await Promise.resolve();
      expect(adapter.dial).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(20_000);
      await starting;
      expect(adapter.dial).toHaveBeenCalledTimes(2);
      await controller.stop();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("quiet relay maintenance", () => {
  it("defers discovery for a healthy session while quiet and resumes it once on activity", async () => {
    jest.useFakeTimers();
    try {
      const { adapter, connection } = adapterHarness();
      adapter.discover = jest.fn(async () => ({
        version: 1 as const,
        relay: { peerId: peer, addresses: [address] },
        validUntil: Date.now() + 60_000,
      }));
      adapter.authenticate = jest.fn(async () => ({
        sessionExpiresAt: Date.now() + 120_000,
        renewAfterMillis: 60_000,
      }));
      const controller = new ManagedRelayController(adapter);
      await controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "managed",
          discoveryUrl: "https://a.example/v1/relay",
        },
      ]);
      controller.setActivity("quiet");
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(adapter.discover).toHaveBeenCalledTimes(1);
      expect(adapter.authenticate).toHaveBeenCalledTimes(61);
      expect(connection.close).not.toHaveBeenCalled();
      expect(controller.states()[0].status).toBe("ready");

      controller.setActivity("active");
      controller.setActivity("active");
      await jest.advanceTimersByTimeAsync(1);
      expect(adapter.discover).toHaveBeenCalledTimes(2);
      await controller.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it("drops expired authentication while suspended and establishes a fresh route on wake", async () => {
    jest.useFakeTimers();
    try {
      const { adapter, connection } = adapterHarness();
      adapter.authenticate = jest.fn(async () => ({
        sessionExpiresAt: Date.now() + 30_000,
        renewAfterMillis: 15_000,
      }));
      const controller = new ManagedRelayController(adapter, () => 1);
      await controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "managed",
          discoveryUrl: "https://a.example/v1/relay",
        },
      ]);
      const route = `${address}/p2p-circuit/p2p/member`;
      expect(controller.eligibleDialAddresses([route])).toEqual([route]);
      controller.setActivity("suspended");
      await jest.advanceTimersByTimeAsync(75_000);
      expect(adapter.discover).toHaveBeenCalledTimes(1);
      expect(adapter.authenticate).toHaveBeenCalledTimes(1);
      expect(adapter.dial).toHaveBeenCalledTimes(1);
      expect(connection.close).toHaveBeenCalled();
      expect(controller.eligibleDialAddresses([route])).toEqual([]);
      expect(controller.states()[0].status).not.toBe("ready");

      controller.setActivity("quiet");
      controller.setActivity("quiet");
      await jest.advanceTimersByTimeAsync(1_000);
      expect(adapter.discover).toHaveBeenCalledTimes(2);
      expect(adapter.authenticate).toHaveBeenCalledTimes(2);
      expect(adapter.dial).toHaveBeenCalledTimes(2);
      expect(controller.states()[0].status).toBe("ready");
      expect(controller.eligibleDialAddresses([route])).toEqual([route]);
      await controller.stop();
    } finally {
      jest.useRealTimers();
    }
  });

  it("shares an in-flight repair after a failed Rendezvous registration", async () => {
    jest.useFakeTimers();
    try {
      const { adapter } = adapterHarness();
      let finishRepair!: () => void;
      const repairing = new Promise<void>((resolve) => {
        finishRepair = resolve;
      });
      adapter.register = jest
        .fn()
        .mockRejectedValueOnce(new Error("transport_unavailable"))
        .mockReturnValue(repairing);
      const controller = new ManagedRelayController(
        adapter,
        () => 0,
        () => Date.now()
      );
      await controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "explicit",
          peerId: peer,
          addresses: [address],
        },
      ]);
      const then = Date.now();
      jest.setSystemTime(then + 500);
      const first = controller.retry("a");
      const second = controller.retry("a");
      await jest.advanceTimersByTimeAsync(0);
      expect(adapter.register).toHaveBeenCalledTimes(2);
      finishRepair();
      await Promise.all([first, second]);
      expect(controller.states()[0].status).toBe("ready");
      await controller.stop();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("discovery freshness", () => {
  it("refreshes the document at validUntil without closing an active authenticated circuit", async () => {
    jest.useFakeTimers();
    try {
      const { adapter, connection } = adapterHarness();
      adapter.discover = jest.fn(async () => ({
        version: 1 as const,
        relay: { peerId: peer, addresses: [address] },
        validUntil: Date.now() + 1_000,
      }));
      const controller = new ManagedRelayController(adapter);
      await controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "managed",
          discoveryUrl: "https://a.example/v1/relay",
        },
      ]);
      await jest.advanceTimersByTimeAsync(1_000);
      expect(adapter.discover).toHaveBeenCalledTimes(2);
      expect(connection.close).not.toHaveBeenCalled();
      expect(controller.states()[0].status).toBe("ready");
      await controller.stop();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("session renewal", () => {
  it("reports the renewal timer and classifies authentication failure without raw errors", async () => {
    jest.useFakeTimers({ now: 1_000_000 });
    const { adapter } = adapterHarness();
    const report = jest.fn();
    adapter.onRenewalDiagnostic = report;
    (adapter.authenticate as jest.Mock)
      .mockResolvedValueOnce({
        sessionExpiresAt: 1_030_000,
        renewAfterMillis: 1_000,
      })
      .mockRejectedValueOnce(new Error("private error with token canary"));
    const controller = new ManagedRelayController(adapter);
    try {
      await controller.setConfigurations([
        {
          key: "private-relay-key",
          name: "Private relay",
          kind: "managed",
          discoveryUrl: "https://private.example/v1/relay",
        },
      ]);
      await jest.advanceTimersByTimeAsync(1_000);

      expect(report.mock.calls.map(([event]) => event)).toEqual([
        {
          phase: "scheduled",
          at: 1_000_000,
          scheduledAt: 1_001_000,
          sessionExpiresAt: 1_030_000,
          transport: "wss",
        },
        {
          phase: "timer_fired",
          at: 1_001_000,
          scheduledAt: 1_001_000,
          sessionExpiresAt: 1_030_000,
          transport: "wss",
        },
        { phase: "started", at: 1_001_000, transport: "wss" },
        { phase: "authenticating", at: 1_001_000, transport: "wss" },
        {
          phase: "failed",
          at: 1_001_000,
          transport: "wss",
          stage: "authentication",
          reason: "unexpected_failure",
        },
      ]);
    } finally {
      await controller.stop();
      jest.useRealTimers();
    }
  });

  it("keeps the existing reservation after a limit refusal and renews the same connection after the hint", async () => {
    const { adapter, connection } = adapterHarness();
    let now = 1_000_000;
    adapter.discover = jest.fn(async () => ({
      version: 1 as const,
      relay: { peerId: peer, addresses: [address] },
      validUntil: now + 30_000,
    }));
    const auth = jest
      .fn()
      .mockImplementationOnce(async () => ({
        sessionExpiresAt: now + 900_000,
        renewAfterMillis: 40_000,
      }))
      .mockImplementationOnce(async () => {
        throw new RelayOperationError("session_limit_exceeded", 300_000);
      })
      .mockImplementationOnce(async () => ({
        sessionExpiresAt: now + 600_000,
        renewAfterMillis: 40_000,
      }));
    adapter.authenticate = auth;
    const controller = new ManagedRelayController(
      adapter,
      () => 0,
      () => now
    );
    await controller.setConfigurations([
      {
        key: "a",
        name: "A",
        kind: "managed",
        discoveryUrl: "https://a.example/v1/relay",
      },
    ]);
    await controller.refreshSession("a");
    expect(controller.states()[0]).toEqual(
      expect.objectContaining({ status: "refused", retryAt: now + 300_000 })
    );
    expect(connection.close).not.toHaveBeenCalled();
    expect(
      controller.eligibleDialAddresses([`${address}/p2p-circuit/p2p/device`])
    ).toEqual([`${address}/p2p-circuit/p2p/device`]);
    await controller.retry("a");
    expect(auth).toHaveBeenCalledTimes(2);
    now += 300_000;
    await controller.retry("a");
    expect(auth).toHaveBeenCalledTimes(3);
    expect(adapter.dial).toHaveBeenCalledTimes(1);
    expect(controller.states()[0].status).toBe("ready");
    await controller.stop();
  });
});

describe("new-model relay settings persistence", () => {
  it("starts empty without a legacy import and retains later normalized settings", async () => {
    let saved: unknown = null;
    const store = {
      readNewModel: async () => saved,
      writeNewModel: async (values: unknown) => {
        saved = values;
      },
    };
    expect(await loadManagedRelayConfigurations(store)).toEqual([]);
    const expected = [
      {
        key: "a",
        name: "A",
        kind: "managed" as const,
        discoveryUrl: "https://relay.example/v1/relay",
      },
    ];
    await saveManagedRelayConfigurations(store, expected);
    expect(await loadManagedRelayConfigurations(store)).toEqual(expected);
  });
});

describe("late reservation ownership", () => {
  it("releases a reservation handle that arrives after the whole-operation deadline", async () => {
    jest.useFakeTimers();
    try {
      const { adapter, connection } = adapterHarness();
      const release = jest.fn(async () => undefined);
      let finishReserve:
        ((value: { release(): Promise<void> }) => void) | undefined;
      adapter.reserve = jest.fn(
        () =>
          new Promise((resolve) => {
            finishReserve = resolve;
          })
      );
      const controller = new ManagedRelayController(adapter, () => 0);
      const starting = controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "explicit",
          peerId: peer,
          addresses: [address],
        },
      ]);
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(15_000);
      await starting;
      expect(controller.states()[0].status).toBe("retrying");
      finishReserve?.({ release });
      await Promise.resolve();
      await Promise.resolve();
      expect(release).toHaveBeenCalledTimes(1);
      expect(connection.close).toHaveBeenCalledTimes(1);
      await controller.stop();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("reviewed lifecycle races", () => {
  it("does not resurrect an older settings reconciliation after a newer empty update", async () => {
    const { adapter } = adapterHarness();
    const first = {
      key: "a",
      name: "A",
      kind: "managed" as const,
      discoveryUrl: "https://a.example/v1/relay",
    };
    const second = {
      key: "b",
      name: "B",
      kind: "managed" as const,
      discoveryUrl: "https://b.example/v1/relay",
    };
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([first]);
    let finishErase: (() => void) | undefined;
    adapter.eraseCredentials = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishErase = resolve;
          })
      )
      .mockImplementation(async () => undefined);
    const older = controller.setConfigurations([second]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(finishErase).toBeDefined();
    const newer = controller.setConfigurations([]);
    finishErase?.();
    await Promise.all([older, newer]);
    expect(controller.configurations()).toEqual([]);
    await controller.stop();
  });

  it("ignores a stale renewal result after its connection is lost", async () => {
    const { adapter, connection } = adapterHarness();
    const access = adapter.accessToken as jest.Mock;
    let finishToken: ((token: string) => void) | undefined;
    access
      .mockImplementationOnce(async () => "initial")
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            finishToken = resolve;
          })
      );
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([
      {
        key: "a",
        name: "A",
        kind: "managed",
        discoveryUrl: "https://a.example/v1/relay",
      },
    ]);
    const renewing = controller.refreshSession("a");
    await Promise.resolve();
    await controller.connectionLost("a", connection);
    finishToken?.("late");
    await renewing;
    expect(controller.states()[0].status).toBe("retrying");
    expect(adapter.authenticate).toHaveBeenCalledTimes(1);
    await controller.stop();
  });

  it("ignores stale Rendezvous repair completion after connection loss", async () => {
    const { adapter, connection } = adapterHarness();
    let now = Date.now();
    let finishRegister: (() => void) | undefined;
    (adapter.register as jest.Mock)
      .mockRejectedValueOnce(new Error("rv_down"))
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishRegister = resolve;
          })
      );
    const controller = new ManagedRelayController(
      adapter,
      () => 0,
      () => now
    );
    await controller.setConfigurations([
      {
        key: "a",
        name: "A",
        kind: "managed",
        discoveryUrl: "https://a.example/v1/relay",
      },
    ]);
    now += 1_000;
    const repairing = controller.retry("a");
    await Promise.resolve();
    await controller.connectionLost("a", connection);
    finishRegister?.();
    await repairing;
    expect(controller.states()[0].status).toBe("retrying");
    await controller.stop();
  });

  it("compensates a late Rendezvous registration after removal", async () => {
    jest.useFakeTimers();
    try {
      const { adapter } = adapterHarness();
      let finishRegister: (() => void) | undefined;
      adapter.register = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finishRegister = resolve;
          })
      );
      adapter.unregister = jest.fn(async () => undefined);
      const controller = new ManagedRelayController(adapter, () => 0);
      const starting = controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "explicit",
          peerId: peer,
          addresses: [address],
        },
      ]);
      await Promise.resolve();
      await jest.advanceTimersByTimeAsync(12_000);
      await starting;
      await controller.remove("a");
      expect(adapter.unregister).toHaveBeenCalledTimes(1);
      finishRegister?.();
      await Promise.resolve();
      await Promise.resolve();
      expect(adapter.unregister).toHaveBeenCalledTimes(2);
      await controller.stop();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("complete relay addresses", () => {
  it("rejects a bare Peer ID multiaddr for an explicit relay", () => {
    expect(() =>
      normalizeRelayConfigurations([
        {
          key: "a",
          name: "A",
          kind: "explicit",
          peerId: peer,
          addresses: [`/p2p/${peer}`],
        },
      ])
    ).toThrow(/complete|dialable/i);
  });

  it("rejects a discovery document with a bare Peer ID multiaddr before dialing", async () => {
    const { adapter } = adapterHarness();
    adapter.discover = jest.fn(async () => ({
      version: 1 as const,
      relay: { peerId: peer, addresses: [`/p2p/${peer}`] },
      validUntil: Date.now() + 30_000,
    }));
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([
      {
        key: "a",
        name: "A",
        kind: "managed",
        discoveryUrl: "https://a.example/v1/relay",
      },
    ]);
    expect(adapter.dial).not.toHaveBeenCalled();
    expect(controller.states()[0].status).toBe("retrying");
    await controller.stop();
  });
});

describe("exact discovery endpoint and Go wire timestamps", () => {
  it("rejects discovery URLs outside the exact /v1/relay route", () => {
    expect(() =>
      normalizeRelayConfigurations([
        {
          key: "a",
          name: "A",
          kind: "managed",
          discoveryUrl: "https://relay.example/other",
        },
      ])
    ).toThrow(/v1\/relay/);
    expect(() =>
      normalizeRelayConfigurations([
        {
          key: "a",
          name: "A",
          kind: "managed",
          discoveryUrl: "https://relay.example/v1/relay/",
        },
      ])
    ).toThrow(/v1\/relay/);
  });

  it("normalizes the actual discovery and auth RFC3339 wire fields into epoch milliseconds", () => {
    const discovery = normalizeDiscoveryResponse({
      version: 1,
      relay: { peerId: peer, addresses: [address] },
      validUntil: "2026-09-27T17:10:00Z",
    });
    expect(discovery.validUntil).toBe(Date.UTC(2026, 8, 27, 17, 10, 0));
    const auth = normalizeRelayAuthResponse({
      ok: true,
      sessionExpiresAt: "2026-09-27T17:20:00.123Z",
      renewAfterMillis: 120_000,
    });
    expect(auth).toEqual({
      sessionExpiresAt: Date.UTC(2026, 8, 27, 17, 20, 0, 123),
      renewAfterMillis: 120_000,
    });
    expect(() =>
      normalizeDiscoveryResponse({
        version: 1,
        relay: { peerId: peer, addresses: [address] },
        validUntil: Date.now(),
      })
    ).toThrow(/RFC3339/);
    expect(() =>
      normalizeRelayAuthResponse({
        ok: true,
        sessionExpiresAt: "2026-09-27T17:20:00+00:00",
        renewAfterMillis: 1_000,
      })
    ).toThrow(/RFC3339/);
  });
});

describe("public settings mutation ordering", () => {
  const original = {
    key: "a",
    name: "A",
    kind: "managed" as const,
    discoveryUrl: "https://a.example/v1/relay",
  };

  it("applies a direct remove after an in-flight identity replacement", async () => {
    const { adapter } = adapterHarness();
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([original]);
    let finishUnregister: (() => void) | undefined;
    adapter.unregister = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishUnregister = resolve;
          })
      )
      .mockImplementation(async () => undefined);
    const replacement = {
      ...original,
      discoveryUrl: "https://new.example/v1/relay",
    };
    const updating = controller.setConfigurations([replacement]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(finishUnregister).toBeDefined();
    const removing = controller.remove("a");
    finishUnregister?.();
    await Promise.all([updating, removing]);
    expect(controller.configurations()).toEqual([]);
    await controller.stop();
  });

  it("finishes old endpoint erasure before a later re-add acquires fresh credentials", async () => {
    const { adapter } = adapterHarness();
    const controller = new ManagedRelayController(adapter);
    let storedCredential: string | null = "old";
    let accessCount = 0;
    adapter.accessToken = jest.fn(async () => {
      accessCount++;
      if (accessCount > 1) storedCredential = "new";
      return storedCredential;
    });
    await controller.setConfigurations([original]);
    let finishErase: (() => void) | undefined;
    adapter.eraseCredentials = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishErase = () => {
            storedCredential = null;
            resolve();
          };
        })
    );
    const removing = controller.setConfigurations([]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(finishErase).toBeDefined();
    const adding = controller.setConfigurations([original]);
    finishErase?.();
    await Promise.all([removing, adding]);
    expect(storedCredential).toBe("new");
    expect(controller.states()[0].status).toBe("ready");
    await controller.stop();
  });
});

describe("independent public relay teardown", () => {
  const a = {
    key: "a",
    name: "A",
    kind: "explicit" as const,
    peerId: "peer-a",
    addresses: ["/dns4/a.example/tcp/443/wss/p2p/peer-a"],
  };
  const b = {
    key: "b",
    name: "B",
    kind: "explicit" as const,
    peerId: "peer-b",
    addresses: ["/dns4/b.example/tcp/443/wss/p2p/peer-b"],
  };

  it("removes B while A unregister is still pending", async () => {
    const { adapter } = adapterHarness();
    const connections = new Map<
      string,
      { verifiedPeerId: string; close: jest.Mock }
    >();
    adapter.dial = jest.fn(async (addr) => {
      const verifiedPeerId = addr.split("/p2p/").pop()!;
      const connection = {
        verifiedPeerId,
        close: jest.fn(async () => undefined),
      };
      connections.set(verifiedPeerId, connection);
      return connection;
    });
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([a, b]);
    let finishA: (() => void) | undefined;
    adapter.unregister = jest.fn((connection) =>
      connection.verifiedPeerId === "peer-a"
        ? new Promise<void>((resolve) => {
            finishA = resolve;
          })
        : Promise.resolve()
    );
    const removingA = controller.remove("a");
    await new Promise((resolve) => setImmediate(resolve));
    expect(finishA).toBeDefined();
    const removingB = controller.remove("b");
    await new Promise((resolve) => setImmediate(resolve));
    expect(connections.get("peer-b")!.close).toHaveBeenCalledTimes(1);
    finishA?.();
    await Promise.all([removingA, removingB]);
    await controller.stop();
  });

  it("stops B while A credential erasure is still pending", async () => {
    const { adapter } = adapterHarness();
    const managedA = {
      key: "a",
      name: "A",
      kind: "managed" as const,
      discoveryUrl: "https://a.example/v1/relay",
    };
    adapter.discover = jest.fn(async () => ({
      version: 1 as const,
      relay: { peerId: "peer-a", addresses: a.addresses },
      validUntil: Date.now() + 30_000,
    }));
    const connections = new Map<
      string,
      { verifiedPeerId: string; close: jest.Mock }
    >();
    adapter.dial = jest.fn(async (addr) => {
      const verifiedPeerId = addr.split("/p2p/").pop()!;
      const connection = {
        verifiedPeerId,
        close: jest.fn(async () => undefined),
      };
      connections.set(verifiedPeerId, connection);
      return connection;
    });
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([managedA, b]);
    let finishErase: (() => void) | undefined;
    adapter.eraseCredentials = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishErase = resolve;
        })
    );
    const removingA = controller.remove("a");
    await new Promise((resolve) => setImmediate(resolve));
    expect(finishErase).toBeDefined();
    const stopping = controller.stop();
    await new Promise((resolve) => setImmediate(resolve));
    expect(connections.get("peer-b")!.close).toHaveBeenCalledTimes(1);
    finishErase?.();
    await Promise.all([removingA, stopping]);
  });
});

describe("bounded independent shutdown", () => {
  it("reports an incomplete stop within fifteen seconds while closing an unrelated relay", async () => {
    jest.useFakeTimers();
    try {
      const { adapter } = adapterHarness();
      adapter.discover = jest.fn(async () => ({
        version: 1 as const,
        relay: {
          peerId: "peer-a",
          addresses: ["/dns4/a.example/tcp/443/wss/p2p/peer-a"],
        },
        validUntil: Date.now() + 30_000,
      }));
      const connections = new Map<
        string,
        { verifiedPeerId: string; close: jest.Mock }
      >();
      adapter.dial = jest.fn(async (addr) => {
        const verifiedPeerId = addr.split("/p2p/").pop()!;
        const connection = {
          verifiedPeerId,
          close: jest.fn(async () => undefined),
        };
        connections.set(verifiedPeerId, connection);
        return connection;
      });
      const controller = new ManagedRelayController(adapter);
      await controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "managed",
          discoveryUrl: "https://a.example/v1/relay",
        },
        {
          key: "b",
          name: "B",
          kind: "explicit",
          peerId: "peer-b",
          addresses: ["/dns4/b.example/tcp/443/wss/p2p/peer-b"],
        },
      ]);
      adapter.eraseCredentials = jest.fn(
        () => new Promise<void>(() => undefined)
      );
      void controller.remove("a").catch(() => undefined);
      await jest.advanceTimersByTimeAsync(0);
      let stopOutcome = "pending";
      void controller.stop().then(
        () => {
          stopOutcome = "completed";
        },
        (error) => {
          stopOutcome = (error as Error).message;
        }
      );
      await jest.advanceTimersByTimeAsync(15_000);
      expect(connections.get("peer-b")!.close).toHaveBeenCalledTimes(1);
      expect(stopOutcome).toBe("deadline_exceeded");
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("relay ownership during teardown", () => {
  const a = {
    key: "a",
    name: "A",
    kind: "managed" as const,
    discoveryUrl: "https://a.example/v1/relay",
  };
  const b = {
    key: "b",
    name: "B",
    kind: "managed" as const,
    discoveryUrl: "https://b.example/v1/relay",
  };

  it("keeps a conflicting Peer ID claimed until its prior reservation and connection are released", async () => {
    const { adapter, calls } = adapterHarness();
    adapter.dial = jest.fn(async () => ({
      verifiedPeerId: peer,
      close: jest.fn(async () => {
        calls.push("close");
      }),
    }));
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([a, b]);
    expect(controller.states().find((state) => state.key === "b")?.status).toBe(
      "conflict"
    );
    let finishUnregister: (() => void) | undefined;
    adapter.unregister = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishUnregister = resolve;
          })
      )
      .mockImplementation(async () => undefined);
    const removing = controller.remove("a");
    await new Promise((resolve) => setImmediate(resolve));
    expect(finishUnregister).toBeDefined();
    expect(controller.states().find((state) => state.key === "b")?.status).toBe(
      "conflict"
    );
    expect(adapter.authenticate).toHaveBeenCalledTimes(1);
    expect(adapter.reserve).toHaveBeenCalledTimes(1);
    finishUnregister?.();
    await removing;
    await new Promise((resolve) => setImmediate(resolve));
    expect(controller.states().find((state) => state.key === "b")?.status).toBe(
      "ready"
    );
    expect(calls.indexOf("release")).toBeLessThan(calls.lastIndexOf("auth"));
    await controller.stop();
  });

  it("does not reacquire a managed endpoint whose credential erasure failed", async () => {
    const { adapter } = adapterHarness();
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([a]);
    const initialTokenCalls = (adapter.accessToken as jest.Mock).mock.calls
      .length;
    adapter.eraseCredentials = jest.fn(async () => {
      throw new Error("erase_failed");
    });
    await expect(controller.remove("a")).rejects.toThrow("erase_failed");
    await new Promise((resolve) => setImmediate(resolve));
    await expect(controller.setConfigurations([a])).rejects.toThrow(
      "erase_failed"
    );
    expect(adapter.accessToken).toHaveBeenCalledTimes(initialTokenCalls);
    expect(adapter.authenticate).toHaveBeenCalledTimes(1);
    expect(controller.states()).toEqual([]);
    await controller.stop();
  });

  it("closes a detached relay even when the state observer throws", async () => {
    const { adapter, connection } = adapterHarness();
    const controller = new ManagedRelayController(adapter);
    const explicit = {
      key: "a",
      name: "A",
      kind: "explicit" as const,
      peerId: peer,
      addresses: [address],
    };
    await controller.setConfigurations([explicit]);
    adapter.onStateChange = jest.fn(() => {
      throw new Error("observer_failed");
    });
    await controller.remove("a");
    expect(connection.close).toHaveBeenCalledTimes(1);
    expect(controller.states()).toEqual([]);
    await controller.stop();
  });

  it("sets up a relay when the state observer throws during addition", async () => {
    const { adapter } = adapterHarness();
    adapter.onStateChange = jest.fn(() => {
      throw new Error("observer_failed");
    });
    const controller = new ManagedRelayController(adapter);
    await controller.setConfigurations([a]);
    expect(controller.states()[0].status).toBe("ready");
    await controller.stop();
  });
});

describe("single relay transport fallback", () => {
  it("uses a later transport when the preferred verified route cannot reserve", async () => {
    const { adapter } = adapterHarness();
    const tcp = `/dns4/relay.example/tcp/4001/p2p/${peer}`;
    const retained = new Set<string>();
    adapter.discover = jest.fn(async () => ({
      version: 1 as const,
      relay: { peerId: peer, addresses: [tcp, address] },
      validUntil: Date.now() + 30_000,
    }));
    adapter.dial = jest.fn(async (route) => {
      retained.add(route);
      return {
        verifiedPeerId: peer,
        route,
        close: async () => {
          retained.delete(route);
        },
      };
    });
    adapter.reserve = jest.fn(async (connection) => {
      if ((connection as typeof connection & { route: string }).route === tcp)
        throw new Error("transport_reset");
      return { release: async () => undefined };
    });
    const controller = new ManagedRelayController(adapter, () => 0);
    try {
      await controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "managed",
          discoveryUrl: "https://relay.example/v1/relay",
        },
      ]);
      expect(controller.states()[0].status).toBe("ready");
      expect([...retained]).toEqual([address]);
    } finally {
      await controller.stop();
    }
    expect(retained.size).toBe(0);
  });
});

describe("relay loss cleanup ownership", () => {
  it.each(["stop", "remove"] as const)(
    "%s waits for a lost connection to close and cannot rearm retry",
    async (action) => {
      jest.useFakeTimers();
      try {
        const { adapter, connection } = adapterHarness();
        const controller = new ManagedRelayController(adapter, () => 0);
        await controller.setConfigurations([
          {
            key: "a",
            name: "A",
            kind: "explicit",
            peerId: peer,
            addresses: [address],
          },
        ]);
        let finishClose: (() => void) | undefined;
        connection.close.mockImplementation(
          () =>
            new Promise<void>((resolve) => {
              finishClose = resolve;
            })
        );
        const lost = controller.connectionLost("a", connection);
        await jest.advanceTimersByTimeAsync(0);
        let completed = false;
        const stopping = (
          action === "stop" ? controller.stop() : controller.remove("a")
        ).then(() => {
          completed = true;
        });
        await jest.advanceTimersByTimeAsync(0);
        expect(completed).toBe(false);
        finishClose?.();
        await Promise.all([lost, stopping]);
        expect(jest.getTimerCount()).toBe(0);
        expect(controller.states()).toEqual([]);
      } finally {
        jest.useRealTimers();
      }
    }
  );
});

describe("fractional relay retry deadlines", () => {
  it("automatically retries after fractional jitter instead of losing the retry timer", async () => {
    jest.useFakeTimers();
    try {
      const { adapter } = adapterHarness();
      (adapter.dial as jest.Mock).mockRejectedValueOnce(new Error("offline"));
      const controller = new ManagedRelayController(adapter, () => 0.333);
      await controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "explicit",
          peerId: peer,
          addresses: [address],
        },
      ]);
      expect(controller.states()[0].status).toBe("retrying");
      await jest.advanceTimersByTimeAsync(667);
      expect(controller.states()[0].status).toBe("ready");
      await controller.stop();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("relay transport selection contract", () => {
  const tcp = `/dns4/relay.example/tcp/4001/p2p/${peer}`;
  const rtc = `/dns4/relay.example/udp/4001/webrtc-direct/certhash/test/p2p/${peer}`;
  const config = {
    key: "a",
    name: "A",
    kind: "explicit" as const,
    peerId: peer,
    addresses: [rtc, address, tcp],
  };

  it("exhausts every eligible family within its own dial bound", async () => {
    jest.useFakeTimers();
    try {
      const { adapter } = adapterHarness();
      const attempts: string[] = [];
      const signals: AbortSignal[] = [];
      adapter.dial = async (route, signal) => {
        attempts.push(route);
        signals.push(signal);
        return new Promise(() => undefined);
      };
      const controller = new ManagedRelayController(adapter, () => 0);
      const starting = controller.setConfigurations([config]);
      await jest.advanceTimersByTimeAsync(60_000);
      await starting;
      expect(attempts).toEqual([tcp, address, rtc]);
      expect(signals.every((signal) => signal.aborted)).toBe(true);
      expect(controller.states()[0]).toEqual(
        expect.objectContaining({
          status: "retrying",
          reason: "all_address_dials_failed",
        })
      );
      expect(adapter.authenticate).not.toHaveBeenCalled();
      expect(adapter.reserve).not.toHaveBeenCalled();
      await controller.stop();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ["invalid_credentials", "login_needed", undefined],
    ["quota_exhausted", "refused", 600_000],
    ["session_limit_exceeded", "refused", 600_000],
    ["rate_limited", "retrying", 600_000],
    ["temporarily_unavailable", "retrying", 600_000],
  ] as const)(
    "does not bypass %s by trying another transport",
    async (code, status, hint) => {
      const { adapter, connection } = adapterHarness();
      adapter.discover = async () => ({
        version: 1,
        relay: { peerId: peer, addresses: config.addresses },
        validUntil: Date.now() + 30_000,
      });
      adapter.authenticate = jest.fn(async () => {
        throw new RelayOperationError(code, hint);
      });
      const controller = new ManagedRelayController(adapter, () => 0);
      try {
        const before = Date.now();
        await controller.setConfigurations([
          {
            key: "a",
            name: "A",
            kind: "managed",
            discoveryUrl: "https://relay.example/v1/relay",
          },
        ]);
        expect(controller.states()[0].status).toBe(status);
        if (hint)
          expect(controller.states()[0].retryAt).toBeGreaterThanOrEqual(
            before + hint
          );
        expect(adapter.dial).toHaveBeenCalledTimes(1);
        expect(connection.close).toHaveBeenCalledTimes(1);
        expect(adapter.reserve).not.toHaveBeenCalled();
        expect(adapter.interactiveLogin).not.toHaveBeenCalled();
        expect(adapter.eraseCredentials).not.toHaveBeenCalled();
      } finally {
        await controller.stop();
      }
    }
  );

  it("recovers selected connection loss through a later family and keeps a healthy connection across higher priority edits", async () => {
    jest.useFakeTimers();
    try {
      const { adapter } = adapterHarness();
      const live = new Set<string>();
      const dialed: string[] = [];
      let lost = false;
      let selected:
        | import("../../../packages/core/network/managedRelays").ManagedRelayConnection
        | undefined;
      adapter.dial = async (route) => {
        dialed.push(route);
        if (lost && route === tcp) throw new Error("tcp_offline");
        live.add(route);
        selected = {
          verifiedPeerId: peer,
          close: async () => {
            live.delete(route);
          },
        };
        return selected;
      };
      const controller = new ManagedRelayController(adapter, () => 0);
      await controller.setConfigurations([config]);
      expect([...live]).toEqual([tcp]);
      lost = true;
      await controller.connectionLost("a", selected);
      await jest.advanceTimersByTimeAsync(500);
      expect(controller.states()[0].status).toBe("ready");
      expect([...live]).toEqual([address]);
      await controller.setConfigurations([
        { ...config, addresses: [tcp, address] },
      ]);
      expect(dialed).toEqual([tcp, tcp, address]);
      await controller.stop();
      expect(live.size).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

it("bounds stop at fifteen seconds while a lost connection close remains pending", async () => {
  jest.useFakeTimers();
  try {
    const { adapter, connection } = adapterHarness();
    const controller = new ManagedRelayController(adapter, () => 0);
    await controller.setConfigurations([
      {
        key: "a",
        name: "A",
        kind: "explicit",
        peerId: peer,
        addresses: [address],
      },
    ]);
    let finish: (() => void) | undefined;
    connection.close.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    const losing = controller.connectionLost("a", connection);
    await jest.advanceTimersByTimeAsync(0);
    const stopping = expect(controller.stop()).rejects.toThrow(
      "deadline_exceeded"
    );
    await jest.advanceTimersByTimeAsync(15_000);
    await stopping;
    finish?.();
    await losing;
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

it("rearms an early automatic retry until the allowed clock deadline while suppressing manual retry", async () => {
  jest.useFakeTimers();
  try {
    const { adapter } = adapterHarness();
    (adapter.dial as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    let clock = 1_000_000;
    const controller = new ManagedRelayController(
      adapter,
      () => 0,
      () => clock
    );
    await controller.setConfigurations([
      {
        key: "a",
        name: "A",
        kind: "explicit",
        peerId: peer,
        addresses: [address],
      },
    ]);
    await jest.advanceTimersByTimeAsync(500);
    await controller.retry("a");
    expect(adapter.dial).toHaveBeenCalledTimes(1);
    expect(controller.states()[0].status).toBe("retrying");
    clock += 500;
    await jest.advanceTimersByTimeAsync(500);
    expect(controller.states()[0].status).toBe("ready");
    await controller.stop();
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
  }
});

it.each([true, false])(
  "renews after initial Rendezvous degradation (repair=%s) and keeps the original expiry after refusal",
  async (canRepair) => {
    jest.useFakeTimers();
    try {
      const { adapter, connection } = adapterHarness();
      const originalExpiry = Date.now() + 60_000;
      if (canRepair)
        (adapter.register as jest.Mock).mockRejectedValueOnce(
          new Error("rv_down")
        );
      else
        (adapter.register as jest.Mock).mockRejectedValue(new Error("rv_down"));
      adapter.authenticate = jest
        .fn()
        .mockResolvedValueOnce({
          sessionExpiresAt: originalExpiry,
          renewAfterMillis: 40_000,
        })
        .mockRejectedValueOnce(
          new RelayOperationError("session_limit_exceeded", 300_000)
        );
      const controller = new ManagedRelayController(adapter, () => 0);
      await controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "managed",
          discoveryUrl: "https://relay.example/v1/relay",
        },
      ]);
      expect(controller.states()[0].status).toBe("degraded");
      await jest.advanceTimersByTimeAsync(500);
      expect(controller.states()[0].status).toBe(
        canRepair ? "ready" : "degraded"
      );
      await jest.advanceTimersByTimeAsync(39_500);
      expect(adapter.authenticate).toHaveBeenCalledTimes(2);
      expect(controller.states()[0].status).toBe("refused");
      expect(connection.close).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(20_000);
      expect(connection.close).toHaveBeenCalledTimes(1);
      await controller.stop();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  }
);

it("tries raw TCP before secure WebSocket with SNI and WebRTC Direct", async () => {
  const { adapter } = adapterHarness();
  const tcp = `/dns4/relay.example/tcp/4001/p2p/${peer}`;
  const sni = `/dns4/relay.example/tcp/443/tls/sni/relay.example/ws/p2p/${peer}`;
  const rtc = `/dns4/relay.example/udp/4001/webrtc-direct/certhash/test/p2p/${peer}`;
  const routes: string[] = [];
  adapter.dial = async (route) => {
    routes.push(route);
    if (route === tcp) throw new Error("tcp_offline");
    return { verifiedPeerId: peer, close: async () => {} };
  };
  const controller = new ManagedRelayController(adapter, () => 0);
  try {
    await controller.setConfigurations([
      {
        key: "a",
        name: "A",
        kind: "explicit",
        peerId: peer,
        addresses: [sni, rtc, tcp],
      },
    ]);
    expect(controller.states()[0].status).toBe("ready");
    expect(routes).toEqual([tcp, sni]);
  } finally {
    await controller.stop();
  }
});

it.each([false, true])(
  "keeps initial relay setup connecting when authentication renewal finishes (failed=%s) before Rendezvous",
  async (renewalFails) => {
    jest.useFakeTimers();
    let finishRegister: (() => void) | undefined;
    let starting: Promise<void> | undefined;
    let controller: ManagedRelayController | undefined;
    try {
      const { adapter } = adapterHarness();
      (adapter.authenticate as jest.Mock).mockResolvedValueOnce({
        sessionExpiresAt: Date.now() + 60_000,
        renewAfterMillis: 1_000,
      });
      if (renewalFails)
        (adapter.authenticate as jest.Mock).mockRejectedValueOnce(
          new Error("renewal_transport_reset")
        );
      adapter.register = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finishRegister = resolve;
          })
      );
      controller = new ManagedRelayController(adapter, () => 0);
      starting = controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "managed",
          discoveryUrl: "https://relay.example/v1/relay",
        },
      ]);
      await jest.advanceTimersByTimeAsync(0);
      expect(controller.states()[0].status).toBe("connecting");
      await jest.advanceTimersByTimeAsync(1_000);
      expect(adapter.authenticate).toHaveBeenCalledTimes(2);
      expect(controller.states()[0].status).toBe("connecting");
      finishRegister?.();
      await starting;
      expect(controller.states()[0].status).toBe("ready");
      await jest.advanceTimersByTimeAsync(500);
      expect(adapter.authenticate).toHaveBeenCalledTimes(renewalFails ? 3 : 2);
    } finally {
      finishRegister?.();
      await starting;
      await controller?.stop();
      jest.useRealTimers();
    }
  }
);

it("keeps Rendezvous degraded and its repair backoff when authentication renewal succeeds", async () => {
  jest.useFakeTimers();
  try {
    const { adapter } = adapterHarness();
    const start = Date.now();
    (adapter.authenticate as jest.Mock).mockResolvedValueOnce({
      sessionExpiresAt: start + 60_000,
      renewAfterMillis: 1_000,
    });
    (adapter.register as jest.Mock).mockRejectedValue(new Error("rv_down"));
    const controller = new ManagedRelayController(adapter, () => 0);
    try {
      await controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "managed",
          discoveryUrl: "https://relay.example/v1/relay",
        },
      ]);
      await jest.advanceTimersByTimeAsync(1_000);
      expect(adapter.authenticate).toHaveBeenCalledTimes(2);
      expect(controller.states()[0]).toEqual(
        expect.objectContaining({
          status: "degraded",
          reason: "rv_down",
          retryAt: start + 1_500,
        })
      );
      await jest.advanceTimersByTimeAsync(500);
      expect(adapter.register).toHaveBeenCalledTimes(3);
      expect(controller.states()[0]).toEqual(
        expect.objectContaining({ status: "degraded", retryAt: start + 3_500 })
      );
    } finally {
      await controller.stop();
    }
  } finally {
    jest.useRealTimers();
  }
});

it.each([20, 100])(
  "recovers authentication renewal (at %s ms) and Rendezvous independently when both fail during initial setup",
  async (renewAfterMillis) => {
    jest.useFakeTimers();
    let rejectInitial: ((error: Error) => void) | undefined;
    let starting: Promise<void> | undefined;
    let controller: ManagedRelayController | undefined;
    try {
      const { adapter } = adapterHarness();
      (adapter.authenticate as jest.Mock)
        .mockResolvedValueOnce({
          sessionExpiresAt: Date.now() + 60_000,
          renewAfterMillis,
        })
        .mockRejectedValueOnce(new Error("renewal_network_down"));
      (adapter.register as jest.Mock).mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectInitial = reject;
          })
      );
      controller = new ManagedRelayController(adapter, () => 0);
      starting = controller.setConfigurations([
        {
          key: "a",
          name: "A",
          kind: "managed",
          discoveryUrl: "https://relay.example/v1/relay",
        },
      ]);
      await jest.advanceTimersByTimeAsync(60);
      rejectInitial?.(new Error("rv_down"));
      await starting;
      await jest.advanceTimersByTimeAsync(1_300);
      expect(adapter.authenticate).toHaveBeenCalledTimes(3);
      expect(adapter.register).toHaveBeenCalledTimes(2);
      expect(controller.states()[0]).toEqual(
        expect.objectContaining({ status: "ready", warning: undefined })
      );
    } finally {
      rejectInitial?.(new Error("fixture_cleanup"));
      await starting;
      await controller?.stop();
      expect(jest.getTimerCount()).toBe(0);
      jest.useRealTimers();
    }
  }
);

it("reports confirmed credential absence only after the pending read finishes", async () => {
  const { adapter } = adapterHarness();
  let completeRead!: (token: null) => void;
  adapter.accessToken = jest.fn(
    () =>
      new Promise((resolve) => {
        completeRead = resolve;
      })
  );
  const states: string[] = [];
  adapter.onStateChange = (entries) => {
    states.push(...entries.map(({ status }) => status));
  };
  const controller = new ManagedRelayController(adapter);
  const starting = controller.setConfigurations([
    {
      key: "a",
      name: "Relay",
      kind: "managed",
      discoveryUrl: "https://relay.example/v1/relay",
    },
  ]);
  try {
    await new Promise((resolve) => setImmediate(resolve));
    expect(controller.states()[0].status).toBe("connecting");
    expect(states).not.toContain("login_needed");
    completeRead(null);
    await starting;
    expect(controller.states()[0]).toMatchObject({
      status: "login_needed",
      reason: "credential_missing",
    });
  } finally {
    completeRead(null);
    await controller.stop();
  }
});

it("reconnects after a late renewal finds the prior session expired", async () => {
  jest.useFakeTimers();
  const { adapter, connection } = adapterHarness();
  const seen: string[] = [];
  adapter.onStateChange = (entries) => {
    seen.push(...entries.map(({ status }) => status));
  };
  const controller = new ManagedRelayController(adapter, () => 0);
  try {
    const resumedConnection = { ...connection, close: jest.fn(async () => {}) };
    (adapter.dial as jest.Mock)
      .mockResolvedValueOnce(connection)
      .mockResolvedValueOnce(resumedConnection);
    await controller.setConfigurations([
      {
        key: "a",
        name: "Relay",
        kind: "managed",
        discoveryUrl: "https://relay.example/v1/relay",
      },
    ]);
    expect(controller.states()[0].status).toBe("ready");
    let offline = true;
    (adapter.accessToken as jest.Mock).mockImplementation(async () => {
      if (offline) throw new RelayAccessError("offline");
      return "secret";
    });

    jest.setSystemTime(Date.now() + 6 * 60 * 60_000);
    await jest.advanceTimersByTimeAsync(40_500);

    expect(connection.close).toHaveBeenCalledTimes(1);
    expect(controller.states()[0]).toMatchObject({
      status: "retrying",
      reason: "offline",
    });
    expect(seen).not.toContain("login_needed");

    offline = false;
    await jest.advanceTimersByTimeAsync(1_000);
    expect(controller.states()[0].status).toBe("ready");
    expect(adapter.authenticate).toHaveBeenLastCalledWith(
      resumedConnection,
      "secret",
      expect.any(AbortSignal)
    );
    expect(adapter.interactiveLogin).not.toHaveBeenCalled();
  } finally {
    await controller.stop();
    jest.useRealTimers();
  }
});

test("joins the credential owner's evidence to the sign-in decision and the rendered action", async () => {
  const { adapter } = adapterHarness();
  const config = {
    kind: "managed" as const,
    key: "relay",
    name: "Relay",
    discoveryUrl: "https://relay.example/v1/relay",
  };
  const observed: Array<[string | undefined, string]> = [];
  adapter.onIncident = (_url, attempt, event) =>
    observed.push([attempt, event.phase]);
  adapter.accessToken = async (_url, _signal, diagnostics) => {
    diagnostics?.record({ phase: "credential_read", state: "ready" });
    diagnostics?.record({
      phase: "refresh_failed",
      reason: "relay_refused_refresh",
    });
    throw new RelayAccessError("relay_refused_refresh");
  };
  const controller = new ManagedRelayController(adapter);
  await controller.setConfigurations([config]);
  expect(controller.states()[0]?.status).toBe("login_needed");
  expect(observed.map(([, phase]) => phase)).toEqual([
    "trigger",
    "credential_read",
    "refresh_failed",
    "sign_in_required",
  ]);
  controller.signInActionRendered(
    config.key,
    "https://replaced.example/v1/relay"
  );
  expect(observed).toHaveLength(4);
  controller.signInActionRendered(config.key, config.discoveryUrl);
  expect(observed.at(-1)?.[1]).toBe("sign_in_action_rendered");
  expect(observed[0][0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(new Set(observed.map(([attempt]) => attempt)).size).toBe(1);
});
