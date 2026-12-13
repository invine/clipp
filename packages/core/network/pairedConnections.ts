import * as log from "../logger.js";
import type { MessagingTransport } from "../messaging/transport.js";
import type { NetworkTrigger } from "../runtime/troubleshootingNetwork.js";
import {
  peerAddressPath,
  peerDialTargets,
  verifiedSignedPeerRecordMultiaddrs,
} from "./peerRecords.js";

export const DEFAULT_PAIRED_PEER_RECONNECT_INTERVAL_MS = 30_000;

export type PairedPeer = {
  deviceId: string;
  multiaddr?: string;
  multiaddrs?: string[];
};

export type PairedPeerConnectionManager = {
  start(): void;
  stop(): Promise<void>;
  reconnectNow(): Promise<void>;
};

export type PairedPeerConnectionManagerOptions = {
  transport: MessagingTransport;
  getPairedPeers: () => Promise<PairedPeer[]>;
  intervalMs?: number;
};

/** Adapts the membership-owned Active Member set to reconnect targets. */
export function activeMemberReconnectPeers(
  membership: Pick<
    import("../trust/identity.js").IdentityManager,
    "activePeerIds" | "get"
  >
): () => Promise<PairedPeer[]> {
  return async () => {
    const [self, activePeerIds] = await Promise.all([
      membership.get(),
      membership.activePeerIds(),
    ]);
    return activePeerIds
      .filter((peerId) => peerId !== self.deviceId)
      .map((deviceId) => ({ deviceId }));
  };
}

export function createPairedPeerConnectionManager(
  options: PairedPeerConnectionManagerOptions
): PairedPeerConnectionManager {
  const intervalMs =
    options.intervalMs ?? DEFAULT_PAIRED_PEER_RECONNECT_INTERVAL_MS;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  let reconnectOperation: Promise<void> | undefined;
  let reconnectRequested = false;

  function reconnectNow(trigger: NetworkTrigger): Promise<void> {
    log.observeNetworkWork("Reconnect check", trigger, "checked", {
      intervalMs,
    });
    if (stopped) {
      log.observeNetworkWork(
        "Network work deferred",
        trigger,
        "transport_unavailable"
      );
      return Promise.resolve();
    }
    if (reconnectOperation) {
      log.observeNetworkWork(
        "Network work deferred",
        trigger,
        "already_running"
      );
      if (trigger !== "scheduled") reconnectRequested = true;
      return reconnectOperation;
    }
    reconnectOperation = (async () => {
      let passTrigger = trigger;
      do {
        reconnectRequested = false;
        try {
          const peers = await options.getPairedPeers();
          if (stopped) return;
          if (!peers.length)
            log.observeNetworkWork(
              "Network work deferred",
              passTrigger,
              "no_trusted_devices"
            );
          const connected = new Set(options.transport.getConnectedPeers());
          await Promise.all(
            peers.map((peer) => connectPeer(peer, connected, passTrigger))
          );
        } catch (error) {
          log.observeNetworkWork("Reconnect check", passTrigger, "failed", {
            intervalMs,
          });
          log.debug("Paired peer reconnect pass failed", error);
        }
        passTrigger = "requested";
      } while (reconnectRequested && !stopped);
    })().finally(() => {
      reconnectOperation = undefined;
    });
    return reconnectOperation;
  }

  async function connectPeer(
    peer: PairedPeer,
    connected: Set<string>,
    trigger: NetworkTrigger
  ): Promise<void> {
    if (stopped || reconnectRequested || !peer?.deviceId) return;
    const connectionInfo = options.transport
      .getPeerConnectionInfo?.()
      ?.find((info) => info.peerId === peer.deviceId);
    const relayOnly =
      connectionInfo?.hasRelay === true && connectionInfo.hasDirect !== true;
    if (connected.has(peer.deviceId) && !relayOnly) {
      log.observeNetworkWork(
        "Network work deferred",
        trigger,
        "already_connected"
      );
      return;
    }

    // An Active Member is permitted to refresh only its own exact record. This
    // repairs stale reachability after an offline interval without ambient
    // discovery or another Pairing ceremony.
    let refreshedTargets: string[] = [];
    if (!relayOnly) {
      await options.transport
        .refreshPeerRecord?.(peer.deviceId)
        .catch((error) => {
          log.debug(
            "Paired peer exact lookup failed; using known reachability",
            {
              peerId: peer.deviceId,
              error: errorMessage(error),
            }
          );
        });
      if (stopped || reconnectRequested) return;
    }
    const refreshedRecord = await options.transport
      .getSignedPeerRecordFor?.(peer.deviceId)
      .catch(() => undefined);
    if (refreshedRecord) {
      refreshedTargets = await verifiedSignedPeerRecordMultiaddrs(
        refreshedRecord,
        peer.deviceId
      ).catch(() => []);
    }
    if (stopped || reconnectRequested) return;

    const allTargets = peerConnectionTargets({
      ...peer,
      multiaddrs: [...refreshedTargets, ...(peer.multiaddrs ?? [])],
    });
    // Restore application reachability first, then probe direct paths on the
    // next pass. Browser runtimes cannot use a desktop's plain LAN WebSocket.
    const targets = relayOnly
      ? allTargets.filter(isDirectConnectionTarget)
      : allTargets.sort(
          (left, right) =>
            Number(peerAddressPath(right) === "relay") -
            Number(peerAddressPath(left) === "relay")
        );
    if (targets.length === 0) {
      log.observeNetworkWork(
        "Network work deferred",
        trigger,
        "no_eligible_address"
      );
      log.debug("Paired peer reconnect skipped: no target", {
        peerId: peer.deviceId,
        relayOnly,
        targets: allTargets,
      });
      return;
    }

    let lastError: unknown;
    for (const target of targets) {
      if (stopped || reconnectRequested) return;
      try {
        await options.transport.connect(target, trigger);
        if (!options.transport.getConnectedPeers().includes(peer.deviceId)) {
          lastError = new Error("peer_not_connected");
          continue;
        }
        log.debug("Paired peer reconnect succeeded", {
          peerId: peer.deviceId,
          target,
        });
        return;
      } catch (err) {
        lastError = err;
      }
    }

    log.debug("Paired peer reconnect failed", {
      peerId: peer.deviceId,
      targets,
      error: errorMessage(lastError),
    });
  }

  return {
    start() {
      if (timer) return;
      stopped = false;
      void reconnectNow("startup");
      timer = setInterval(() => void reconnectNow("scheduled"), intervalMs);
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      await reconnectOperation;
    },
    reconnectNow: () => reconnectNow("requested"),
  };
}

export function peerConnectionTargets(peer: PairedPeer): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (target: unknown) => {
    if (typeof target !== "string") return;
    const trimmed = target.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };

  peerDialTargets(peer.deviceId, [
    ...(peer.multiaddrs ?? []),
    ...(typeof peer.multiaddr === "string" ? [peer.multiaddr] : []),
  ]).forEach(add);
  add(peer.deviceId);
  return out.sort((a, b) => targetDialPriority(a) - targetDialPriority(b));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err ?? "unknown_error");
}

function isDirectConnectionTarget(target: string): boolean {
  return peerAddressPath(target) === "direct";
}

function targetDialPriority(target: string): number {
  const path = peerAddressPath(target);
  if (path === "direct" && target.includes("/webrtc")) return 0;
  if (path === "direct") return 1;
  if (path === "relay") return 2;
  return 3;
}
