jest.mock(
  "@multiformats/multiaddr",
  () => ({ multiaddr: (address: string) => ({ toString: () => address }) }),
  { virtual: true }
);

import { createAndroidManagedRelayAdapter } from "../../apps/android/src/managedRelayRuntime";
import type { AndroidManagedRelayHost } from "../../apps/android/src/managedRelayRuntime";
import type { AndroidManagedRelayAuth } from "../../apps/android/src/managedRelayAuth";

const endpoint = "https://relay.example/v1/relay";
const peer = "12D3KooWGVgpvsG4YReZDibWrpQvVVWxh2njEoR4dvrmHPp3tDex";
const webrtc = `/dns4/relay.example/udp/443/webrtc-direct/p2p/${peer}`;
const wss = `/dns4/relay.example/tcp/443/wss/p2p/${peer}`;

describe("Android managed relay runtime adapter", () => {
  it("prefers WSS, rejects unsupported transports, and never moves the discovery request to another endpoint", async () => {
    const host = {
      supportsAddress: jest.fn((_address: string) => true),
    } as unknown as AndroidManagedRelayHost;
    const accessToken = "ory_at_Native.CaseSensitive";
    const auth = {
      accessToken: jest.fn(async () => accessToken),
    } as unknown as AndroidManagedRelayAuth;
    const native = {
      getDiscovery: jest.fn(async (_url: string, _token: string) => ({
        status: 200,
        body: JSON.stringify({
          version: 1,
          relay: { peerId: peer, addresses: [webrtc, wss] },
          validUntil: new Date(Date.now() + 30_000).toISOString(),
        }),
      })),
    };
    const adapter = createAndroidManagedRelayAdapter(
      host,
      auth,
      native,
      () => undefined
    );
    expect(
      adapter.supportsAddress(`/dns4/relay.example/tcp/443/p2p/${peer}`)
    ).toBe(false);
    expect(adapter.supportsAddress(wss)).toBe(true);
    expect(
      adapter.supportsAddress(
        `/dns4/relay.example/tcp/443/tls/sni/relay.example/ws/p2p/${peer}`
      )
    ).toBe(true);
    const signal = new AbortController().signal;
    const token = await adapter.accessToken(endpoint, signal);
    const result = await adapter.discover(endpoint, token!, signal);
    expect(auth.accessToken).toHaveBeenCalledWith(endpoint, signal);
    expect(native.getDiscovery).toHaveBeenCalledWith(
      endpoint,
      "ory_at_Native.CaseSensitive"
    );
    expect(result.relay.addresses).toEqual([wss, webrtc]);
  });

  it("rejects oversized discovery without returning a document", async () => {
    const host = {
      supportsAddress: () => true,
    } as unknown as AndroidManagedRelayHost;
    const adapter = createAndroidManagedRelayAdapter(
      host,
      {} as AndroidManagedRelayAuth,
      {
        getDiscovery: async () => ({ status: 200, body: "x".repeat(16_385) }),
      },
      () => undefined
    );
    await expect(
      adapter.discover(endpoint, "token", new AbortController().signal)
    ).rejects.toThrow("discovery_too_large");
  });

  it("reports only the transport family of a retained authenticated relay session", () => {
    const onAuthenticatedTransport = jest.fn();
    const adapter = createAndroidManagedRelayAdapter(
      {} as AndroidManagedRelayHost,
      {} as AndroidManagedRelayAuth,
      { getDiscovery: async () => ({ status: 200, body: "" }) },
      () => undefined,
      { onAuthenticatedTransport }
    );
    const at = 1;
    const scheduled = {
      phase: "scheduled" as const,
      scheduledAt: 2,
      sessionExpiresAt: 3,
      at,
    };
    adapter.onRenewalDiagnostic?.({ phase: "started", at, transport: "wss" });
    adapter.onRenewalDiagnostic?.({ ...scheduled, transport: "tcp" });
    adapter.onRenewalDiagnostic?.({ ...scheduled, transport: "unknown" });
    adapter.onRenewalDiagnostic?.({ ...scheduled, transport: "wss" });
    adapter.onRenewalDiagnostic?.({ ...scheduled, transport: "webrtc_direct" });
    expect(onAuthenticatedTransport.mock.calls).toEqual([
      ["wss"],
      ["webrtc_direct"],
    ]);
  });
});
