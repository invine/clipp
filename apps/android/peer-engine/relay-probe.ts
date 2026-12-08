import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setDefaultCACertificates } from "node:tls";
import { generateKeyPair } from "@libp2p/crypto/keys";
import { peerIdFromPrivateKey } from "@libp2p/peer-id";
import { createAndroidManagedRelayAdapter } from "../src/managedRelayRuntime.js";
import { createLibp2pMessagingTransport } from "../../../packages/core/network/engine.js";
import {
  ManagedRelayController,
  normalizeDiscoveryResponse,
} from "../../../packages/core/network/managedRelays.js";
import {
  decodeLiveClipFrame,
  encodeLiveClipFrame,
  LIVE_CLIP_PROTOCOL,
} from "../../../packages/core/protocols/liveClip.js";

const fixtureConfig = new URL("./relay-fixture.json", import.meta.url);
const fixtureCertificates = new URL("./relay-fixture-ca.pem", import.meta.url);
const relayAddressPattern =
  /^\/(?:dns4\/localhost\/tcp\/\d+\/tls\/ws|ip4\/10\.0\.2\.2\/udp\/\d+\/webrtc-direct\/certhash\/[^/]+)\/p2p\/[^/]+$/;

export async function readRelayFixture() {
  let config: string;
  try {
    config = await readFile(fixtureConfig, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
  if (config.length > 512) throw new Error("fixture_configuration_too_large");
  const { discoveryUrl, expectedTransport } = JSON.parse(config);
  if (
    typeof discoveryUrl !== "string" ||
    !/^https:\/\/127\.0\.0\.1:\d+\/v1\/relay$/.test(discoveryUrl) ||
    (expectedTransport !== "wss" && expectedTransport !== "webrtc-direct")
  ) {
    throw new Error("invalid_fixture_configuration");
  }
  const pem = await readFile(fixtureCertificates, "utf8");
  const certificates = pem.match(
    /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g
  );
  if (pem.length > 8192 || certificates?.length !== 2)
    throw new Error("invalid_fixture_certificates");
  return { discoveryUrl, expectedTransport, certificates };
}

export async function runRelayProbe(
  fixture: NonNullable<Awaited<ReturnType<typeof readRelayFixture>>>
): Promise<number> {
  setDefaultCACertificates(fixture.certificates);

  async function discover(url: string, token: string) {
    if (url !== fixture.discoveryUrl || (token !== "a" && token !== "b"))
      throw new Error("fixture_discovery_outside_scope");
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status !== 200) throw new Error("fixture_discovery_failed");
    const body = await response.text();
    if (body.length > 8192) throw new Error("fixture_discovery_too_large");
    const { relay } = normalizeDiscoveryResponse(JSON.parse(body));
    if (
      relay.addresses.length !== 2 ||
      !relay.addresses.every((address) => relayAddressPattern.test(address))
    ) {
      throw new Error("fixture_advertised_address_outside_scope");
    }
    return { status: response.status, body, relay };
  }

  const initial = await discover(fixture.discoveryUrl, "a").catch(
    () => undefined
  );
  if (!initial) return 22;

  const keys = await Promise.all([
    generateKeyPair("Ed25519"),
    generateKeyPair("Ed25519"),
  ]);
  const peers = keys.map((key) => peerIdFromPrivateKey(key).toString());
  const transports = keys.map((key, index) =>
    createLibp2pMessagingTransport({
      privateKey: key,
      relayAddresses: [],
      enableMdns: false,
      enableWebSocketListener: false,
      enableRelayReservations: false,
      relayOnly: { isRelayPeer: (id) => id === initial.relay.peerId },
      isPeerKnown: async (id) => id === peers[1 - index],
    })
  );
  const controllers: ManagedRelayController[] = [];
  const relayName = "owned-android-fixture";

  let stage = 23;
  try {
    for (const [index, transport] of transports.entries()) {
      await transport.start();
      const host = transport.managedRelayHost((connection) => {
        void controllers[index]?.connectionLost(relayName, connection);
      });
      const rejectInteractive = async () => {
        throw new Error("fixture_interactive_auth_unavailable");
      };
      const controller = new ManagedRelayController(
        createAndroidManagedRelayAdapter(
          host,
          {
            accessToken: async () => (index === 0 ? "a" : "b"),
            erase: rejectInteractive,
            login: rejectInteractive,
            openAccount: rejectInteractive,
          },
          { getDiscovery: discover },
          () => {}
        )
      );
      controllers.push(controller);
      transport.setEligibleDialAddresses((addresses) =>
        controller.eligibleDialAddresses(addresses)
      );
    }

    await Promise.all(
      controllers.map((controller) =>
        controller.setConfigurations([
          {
            key: relayName,
            name: "Owned Android fixture",
            kind: "managed",
            discoveryUrl: fixture.discoveryUrl,
          },
        ])
      )
    );

    const expectedRoute =
      fixture.expectedTransport === "wss"
        ? /\/(?:tls\/ws|wss)(?:\/|$)/
        : /\/webrtc-direct\//;
    const assertRetainedRoutes = () => {
      for (const [index, transport] of transports.entries()) {
        const state = controllers[index].states()[0];
        const relayConnection = transport
          .getPeerConnectionInfo()
          .find((peer) => peer.peerId === initial.relay.peerId);
        if (
          state.status !== "ready" ||
          state.peerId !== initial.relay.peerId ||
          relayConnection?.addrs.length !== 1 ||
          !expectedRoute.test(relayConnection.addrs[0])
        ) {
          throw new Error("fixture_authenticated_route_unavailable");
        }
      }
    };
    assertRetainedRoutes();

    stage = 24;
    const [receiver, sender] = transports;
    const capturedAt = Date.now();
    const clip = {
      id: randomUUID(),
      type: "text" as const,
      content: "Clipp owned relay fixture",
      originPeerId: peers[1],
      capturedAt,
      shareExpiresAt: capturedAt + 60_000,
    };
    const received = Promise.withResolvers<void>();
    let receivedCount = 0;
    receiver.onMessage(LIVE_CLIP_PROTOCOL, (from, data) => {
      const remote = decodeLiveClipFrame(data)?.clip;
      if (
        from === clip.originPeerId &&
        remote?.id === clip.id &&
        remote.content === clip.content
      ) {
        receivedCount++;
        received.resolve();
      }
    });

    const address = initial.relay.addresses.find((candidate) =>
      expectedRoute.test(candidate)
    );
    if (!address) throw new Error("fixture_route_unavailable");
    const timeout = setTimeout(
      () => received.reject(new Error("fixture_clip_timed_out")),
      6_000
    );
    try {
      await Promise.all([
        sender.send(
          LIVE_CLIP_PROTOCOL,
          `${address}/p2p-circuit/p2p/${peers[0]}`,
          encodeLiveClipFrame({ clip })
        ),
        received.promise,
      ]);
    } finally {
      clearTimeout(timeout);
    }
    if (
      receivedCount !== 1 ||
      !sender
        .getPeerConnectionInfo()
        .some((peer) => peer.peerId === peers[0] && peer.hasRelay)
    )
      throw new Error("fixture_peer_circuit_unavailable");
    assertRetainedRoutes();
    stage = 20;
  } catch {
    // The acceptance runner observes fixed stage codes, with no peer or Clip values.
  } finally {
    const relayClosures = await Promise.allSettled(
      controllers.map((controller) => controller.stop())
    );
    const nodeClosures = await Promise.allSettled(
      transports.map((transport) => transport.stop())
    );
    if (
      [...relayClosures, ...nodeClosures].some(
        (result) => result.status === "rejected"
      )
    )
      stage = 25;
  }
  return stage;
}
