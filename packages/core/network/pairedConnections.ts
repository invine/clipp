import * as log from "../logger.js";
import type { MessagingTransport } from "../messaging/transport.js";
import type { NetworkTrigger } from "../runtime/troubleshootingNetwork.js";
import {
  peerAddressPath,
  peerDialTargets,
  verifiedSignedPeerRecordMultiaddrs,
} from "./peerRecords.js";
import { canAttemptNetwork, type NetworkActivity } from "./networkActivity.js";

const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 300_000, 900_000];
const MAX_RETRY_DELAY_MS = 900_000;
const MAX_DISCOVERED_ROUTES = 32;

export type PairedPeer = {
  deviceId: string;
  multiaddr?: string;
  multiaddrs?: string[];
};

export type PairedPeerConnectionManager = {
  start(): void;
  stop(): Promise<void>;
  reconnectNow(): Promise<void>;
  setActivity(activity: NetworkActivity): void;
  membershipChanged(): void;
  setUsableRelayRoutes(routes: readonly string[]): void;
};

export type PairedPeerConnectionManagerOptions = {
  transport: MessagingTransport;
  getPairedPeers: () => Promise<PairedPeer[]>;
  onMembershipChanged?: (listener: () => void) => () => void;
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

type Reachability = "unreachable" | "relayed" | "direct";

type RetryState = {
  peer: PairedPeer;
  discoveredTargets: string[];
  reachability: Reachability;
  failures: number;
  dueAt: number;
  attempt?: AbortController;
  flight?: Promise<void>;
  pendingTrigger?: NetworkTrigger;
  probeWhileQuiet: boolean;
};

export function createPairedPeerConnectionManager(
  options: PairedPeerConnectionManagerOptions
): PairedPeerConnectionManager {
  const { transport } = options;
  const retries = new Map<string, RetryState>();
  const flights = new Set<Promise<void>>();
  const subscriptions: Array<() => void> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let managedRelayRoutes = new Set<string>();
  let announcedRelayRoutes = new Set<string>();
  let forceDispatch: Promise<Promise<void>[]> | undefined;
  let forceProbeWhileQuiet = false;
  let membershipGeneration = 0;
  let membershipRetryAt: number | undefined;
  let lifecycleGeneration = 0;
  let readingMembership: Promise<void> | undefined;
  let activity: NetworkActivity = "active";
  let started = false;
  let stopped = false;

  function updateReachability(
    state: RetryState,
    connected: Set<string>,
    relayOnly: Set<string>
  ): void {
    const id = state.peer.deviceId;
    const reachability = !connected.has(id)
      ? "unreachable"
      : relayOnly.has(id)
        ? "relayed"
        : "direct";
    if (state.reachability === reachability) return;
    state.reachability = reachability;
    state.failures = 0;
    state.dueAt =
      reachability === "direct"
        ? Infinity
        : reachability === "relayed"
          ? Date.now() + RETRY_DELAYS_MS[0]
          : Date.now();
  }

  function refreshReachability(states: Iterable<RetryState>): void {
    const connected = new Set(transport.getConnectedPeers());
    const relayOnly = new Set(
      transport
        .getPeerConnectionInfo?.()
        .filter((info) => info.hasRelay && !info.hasDirect)
        .map((info) => info.peerId)
    );
    for (const state of states) updateReachability(state, connected, relayOnly);
  }

  function updateMembership(): Promise<void> {
    if (readingMembership) return readingMembership;
    readingMembership = (async () => {
      let generation: number;
      let peers: PairedPeer[];
      do {
        generation = membershipGeneration;
        peers = await options.getPairedPeers();
        if (stopped) return;
      } while (generation !== membershipGeneration);
      membershipRetryAt = undefined;
      const active = new Set<string>();
      for (const peer of peers) {
        if (!peer?.deviceId) continue;
        active.add(peer.deviceId);
        const state = retries.get(peer.deviceId);
        if (state) state.peer = peer;
        else {
          retries.set(peer.deviceId, {
            peer,
            discoveredTargets: [],
            reachability: "unreachable",
            failures: 0,
            dueAt: Date.now(),
            probeWhileQuiet: false,
          });
        }
      }
      for (const [peerId, state] of retries) {
        if (active.has(peerId)) continue;
        retries.delete(peerId);
        state.attempt?.abort();
      }
    })()
      .catch((error) => {
        membershipRetryAt = Date.now() + RETRY_DELAYS_MS[0];
        throw error;
      })
      .finally(() => {
        readingMembership = undefined;
      });
    return readingMembership;
  }

  function canRun(state: RetryState, probeWhileQuiet = false): boolean {
    return (
      !stopped &&
      canAttemptNetwork(activity) &&
      retries.get(state.peer.deviceId) === state &&
      state.reachability !== "direct" &&
      (activity === "active" ||
        state.reachability !== "relayed" ||
        probeWhileQuiet)
    );
  }

  function schedule(): void {
    clearTimeout(timer);
    timer = undefined;
    if (!started || stopped || !canAttemptNetwork(activity)) return;
    let next = Infinity;
    for (const state of retries.values()) {
      if (!state.flight && canRun(state)) next = Math.min(next, state.dueAt);
    }
    if (membershipRetryAt !== undefined) next = membershipRetryAt;
    if (!Number.isFinite(next)) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        void runPass();
      },
      Math.max(0, next - Date.now())
    );
  }

  function runPass(
    force = false,
    probeWhileQuiet = false,
    trigger: NetworkTrigger = "scheduled"
  ): Promise<void> {
    log.observeNetworkWork("Reconnect check", trigger, "checked");
    if (!force) {
      return dispatch(false, trigger).then(async (due) => {
        await Promise.all(due);
      });
    }
    forceProbeWhileQuiet ||= probeWhileQuiet;
    if (!forceDispatch) {
      forceDispatch = dispatch(true, trigger).finally(() => {
        forceDispatch = undefined;
        forceProbeWhileQuiet = false;
      });
    }
    return forceDispatch.then(async (due) => {
      await Promise.all(due);
    });
  }

  async function dispatch(
    force: boolean,
    trigger: NetworkTrigger
  ): Promise<Promise<void>[]> {
    if (stopped) return [];
    const generation = lifecycleGeneration;
    try {
      await updateMembership();
      if (
        stopped ||
        generation !== lifecycleGeneration ||
        (!force && forceDispatch)
      )
        return [];
      refreshReachability(retries.values());
      if (!retries.size)
        log.observeNetworkWork(
          "Network work deferred",
          trigger,
          "no_trusted_devices"
        );
      const due: Promise<void>[] = [];
      const allowQuietProbe = force && forceProbeWhileQuiet;
      for (const state of retries.values()) {
        if (!canRun(state, allowQuietProbe)) {
          if (state.reachability === "direct")
            log.observeNetworkWork(
              "Network work deferred",
              trigger,
              "already_connected"
            );
          continue;
        }
        if (force || state.dueAt <= Date.now())
          due.push(queueAttempt(state, force, allowQuietProbe, trigger));
      }
      schedule();
      return due;
    } catch (error) {
      log.debug("Paired peer reconnect pass failed", error);
      schedule();
      return [];
    }
  }

  function queueAttempt(
    state: RetryState,
    force: boolean,
    probeWhileQuiet: boolean,
    trigger: NetworkTrigger
  ): Promise<void> {
    if (state.flight) {
      if (force) {
        state.pendingTrigger = trigger;
        state.probeWhileQuiet ||= probeWhileQuiet;
      }
      return state.flight;
    }
    let allowQuietProbe = probeWhileQuiet;
    let attemptTrigger = trigger;
    const flight = (async () => {
      do {
        state.pendingTrigger = undefined;
        state.probeWhileQuiet = false;
        if (!canRun(state, allowQuietProbe)) break;
        const attempt = new AbortController();
        state.attempt = attempt;
        try {
          await connectPeer(
            state,
            attempt.signal,
            allowQuietProbe,
            attemptTrigger
          );
        } catch (error) {
          setFailed(state);
          log.debug("Paired peer reconnect attempt failed", error);
        } finally {
          state.attempt = undefined;
        }
        allowQuietProbe = state.probeWhileQuiet;
        attemptTrigger = state.pendingTrigger ?? attemptTrigger;
      } while (state.pendingTrigger);
    })().finally(() => {
      state.flight = undefined;
      flights.delete(flight);
      schedule();
    });
    state.flight = flight;
    flights.add(flight);
    return flight;
  }

  function setFailed(state: RetryState): void {
    const delay =
      RETRY_DELAYS_MS[Math.min(state.failures, RETRY_DELAYS_MS.length - 1)];
    state.failures = Math.min(state.failures + 1, RETRY_DELAYS_MS.length - 1);
    state.dueAt =
      Date.now() +
      Math.min(
        MAX_RETRY_DELAY_MS,
        Math.round(delay * (0.8 + Math.random() * 0.4))
      );
  }

  async function connectPeer(
    state: RetryState,
    signal: AbortSignal,
    probeWhileQuiet: boolean,
    trigger: NetworkTrigger
  ): Promise<void> {
    const { deviceId } = state.peer;
    const initialReachability = state.reachability;
    const relayOnly = initialReachability === "relayed";

    async function stillEligible(): Promise<boolean> {
      if (
        signal.aborted ||
        state.pendingTrigger ||
        !canRun(state, probeWhileQuiet)
      )
        return false;
      await updateMembership();
      refreshReachability([state]);
      return (
        !signal.aborted &&
        !state.pendingTrigger &&
        canRun(state, probeWhileQuiet) &&
        state.reachability === initialReachability
      );
    }

    // Refresh only the Active Member's exact record. Optional direct probes
    // use the already verified record and preserve a working Relayed Connection.
    if (!relayOnly && transport.refreshPeerRecord) {
      await transport.refreshPeerRecord(deviceId, signal).catch((error) => {
        log.debug("Paired peer exact lookup failed; using known reachability", {
          peerId: deviceId,
          error: errorMessage(error),
        });
      });
      if (!(await stillEligible())) return;
    }
    const record = await transport
      .getSignedPeerRecordFor?.(deviceId)
      .catch(() => undefined);
    const refreshedTargets = record
      ? await verifiedSignedPeerRecordMultiaddrs(record, deviceId).catch(
          () => []
        )
      : [];
    if (!(await stillEligible())) return;

    const allTargets = peerConnectionTargets({
      ...state.peer,
      multiaddrs: [
        ...refreshedTargets,
        ...(state.peer.multiaddrs ?? []),
        ...state.discoveredTargets,
      ],
    });
    const targets = relayOnly
      ? allTargets.filter(isDirectConnectionTarget)
      : allTargets.sort(
          (left, right) =>
            Number(peerAddressPath(right) === "relay") -
            Number(peerAddressPath(left) === "relay")
        );

    if (!targets.length) {
      log.observeNetworkWork(
        "Network work deferred",
        trigger,
        "no_eligible_address"
      );
    }
    let lastError: unknown;
    for (const target of targets) {
      if (
        signal.aborted ||
        state.pendingTrigger ||
        !canRun(state, probeWhileQuiet)
      )
        return;
      try {
        await transport.connect(target, signal, trigger);
      } catch (error) {
        lastError = error;
      }
      if (!(await stillEligible())) {
        if (state.reachability !== initialReachability) {
          log.debug("Paired peer reachability changed", {
            peerId: deviceId,
            target,
          });
        }
        return;
      }
    }

    setFailed(state);
    log.debug("Paired peer reconnect failed", {
      peerId: deviceId,
      targets,
      error: errorMessage(lastError),
    });
  }

  function peerDiscovered(peerId: string, targets: string[]): void {
    const state = retries.get(peerId);
    if (!state || stopped) return;
    const added = targets.filter(
      (target) => !state.discoveredTargets.includes(target)
    );
    if (!added.length) return;
    state.discoveredTargets = [
      ...new Set([...state.discoveredTargets, ...added]),
    ].slice(-MAX_DISCOVERED_ROUTES);
    refreshReachability([state]);
    if (canRun(state)) void queueAttempt(state, true, false, "discovery");
  }

  function peerChanged(peerId: string): void {
    const state = retries.get(peerId);
    if (!state || stopped) return;
    refreshReachability([state]);
    schedule();
  }

  function relayRoutesChanged(
    routes: Set<string>,
    other: Set<string>,
    previous: Set<string>
  ): void {
    const added = [...routes].some(
      (route) => !previous.has(route) && !other.has(route)
    );
    if (started && added && canAttemptNetwork(activity)) void runPass(true);
  }

  function membershipChanged(): void {
    membershipGeneration++;
    if (started) void runPass();
  }

  return {
    start() {
      if (started) return;
      started = true;
      stopped = false;
      const unsubscribeMembership =
        options.onMembershipChanged?.(membershipChanged);
      const unsubscribePeer =
        transport.subscribePeerReachability?.(peerChanged);
      if (unsubscribeMembership) subscriptions.push(unsubscribeMembership);
      if (unsubscribePeer) subscriptions.push(unsubscribePeer);
      const unsubscribeDiscovery =
        transport.subscribePeerDiscovery?.(peerDiscovered);
      if (unsubscribeDiscovery) subscriptions.push(unsubscribeDiscovery);
      const unsubscribeRelay = transport.subscribeRelayReachability?.(
        (routes) => {
          const previous = announcedRelayRoutes;
          announcedRelayRoutes = new Set(routes);
          relayRoutesChanged(
            announcedRelayRoutes,
            managedRelayRoutes,
            previous
          );
        }
      );
      if (unsubscribeRelay) subscriptions.push(unsubscribeRelay);
      void runPass(false, false, "startup");
    },
    async stop() {
      started = false;
      stopped = true;
      lifecycleGeneration++;
      membershipGeneration++;
      clearTimeout(timer);
      timer = undefined;
      for (const unsubscribe of subscriptions.splice(0)) unsubscribe();
      for (const state of retries.values()) state.attempt?.abort();
      retries.clear();
      membershipRetryAt = undefined;
      managedRelayRoutes.clear();
      announcedRelayRoutes.clear();
      await Promise.allSettled([readingMembership, ...flights]);
    },
    reconnectNow: () => runPass(true, true, "requested"),
    membershipChanged,
    setUsableRelayRoutes(routes) {
      const previous = managedRelayRoutes;
      managedRelayRoutes = new Set(routes);
      relayRoutesChanged(managedRelayRoutes, announcedRelayRoutes, previous);
    },
    setActivity(next) {
      if (activity === next) return;
      const previous = activity;
      activity = next;
      if (!canAttemptNetwork(next)) {
        for (const state of retries.values()) state.attempt?.abort();
      } else if (
        started &&
        (!canAttemptNetwork(previous) || next === "active")
      ) {
        void runPass(true);
      }
      schedule();
    },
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
