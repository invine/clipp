import { multiaddr } from "@multiformats/multiaddr";
import { ensureLegacyMultiaddrApi } from "./multiaddrCompat.js";
import {
  lookupRendezvousPeer,
  registerOnRendezvous,
  unregisterFromRendezvous,
} from "./rendezvous.js";
import * as log from "../logger.js";
import type { NetworkTrigger } from "../runtime/troubleshootingNetwork.js";
import {
  canAttemptNetwork,
  networkDialOptions,
  type NetworkActivity,
} from "./networkActivity.js";

type RelayLifecycleOptions = {
  enableRelayReservations?: boolean;
  enableRendezvous?: boolean;
  rendezvousTopic?: string;
  rendezvousIntervalMs?: number;
  rendezvousTimeoutMs?: number;
  relayReservationRetryMs?: number;
  dialTimeoutMs?: number;
};

/** Owns relay work on an existing Device Identity host. It never starts or stops the host. */
export class RelayLifecycle {
  private node: any = null;
  private relays: string[] = [];
  private generation = 0;
  private ready = false;
  private activity: NetworkActivity = "active";
  private reservationStore: any;
  private reservationWork: Promise<void> | null = null;
  private readonly reservationRetries = new Map<
    string,
    { at: number; failures: number }
  >();
  private rendezvousTimer: ReturnType<typeof setTimeout> | null = null;
  private reservationTimer: ReturnType<typeof setTimeout> | null = null;
  private rendezvousRunning = false;
  private rendezvousPending = false;
  private lastReachability: string | undefined;
  private readonly rendezvousSchedule = new Map<
    string,
    { at: number; failures: number }
  >();
  private readonly registered = new Set<string>();
  private readonly ownedConnections = new Map<string, Set<any>>();
  private readonly relayPeers = new Map<string, any>();
  private readonly relayListenersByAddress = new Map<string, any>();
  private readonly closedListeners = new WeakSet<object>();

  constructor(
    private readonly options: RelayLifecycleOptions,
    private readonly selfMultiaddrs: () => string[],
    private readonly signedPeerRecord: () => Promise<Uint8Array>,
    private readonly reachabilityChanged: () => void
  ) {}

  async start(node: any, relays: string[]): Promise<void> {
    if (this.node) return;
    this.node = node;
    this.relays = [...relays];
    node.addEventListener?.("connection:close", this.onConnectionClose);
    this.reservationStore = this.relayReservationStore(node);
    this.reservationStore?.addEventListener?.(
      "relay:created-reservation",
      this.onReservationChanged
    );
    this.reservationStore?.addEventListener?.(
      "relay:removed",
      this.onReservationChanged
    );
    this.ready = false;
    const generation = ++this.generation;
    log.info("Relay reservation setup", {
      configuredRelays: relays,
      circuitRelays: relays,
      enableRelayReservations: this.options.enableRelayReservations !== false,
    });
    if (canAttemptNetwork(this.activity))
      await this.connectRelays(node, relays, generation);
    if (!this.isCurrent(generation)) return;
    await this.ensureReservations(generation, "relay-startup");
    if (!this.isCurrent(generation)) return;
    this.ready = true;
    this.triggerRendezvous(generation);
  }

  async stop(): Promise<void> {
    const node = this.node;
    const relays = [...this.relays];
    ++this.generation;
    this.node = null;
    this.relays = [];
    this.ready = false;
    this.rendezvousPending = false;
    this.lastReachability = undefined;
    this.rendezvousSchedule.clear();
    this.rendezvousRunning = false;
    this.reservationWork = null;
    this.reservationRetries.clear();
    this.reservationStore?.removeEventListener?.(
      "relay:created-reservation",
      this.onReservationChanged
    );
    this.reservationStore?.removeEventListener?.(
      "relay:removed",
      this.onReservationChanged
    );
    this.reservationStore = undefined;
    if (this.rendezvousTimer) clearTimeout(this.rendezvousTimer);
    if (this.reservationTimer) clearTimeout(this.reservationTimer);
    this.rendezvousTimer = null;
    this.reservationTimer = null;
    const registered = [...this.registered];
    this.registered.clear();
    if (!node) return;
    node.removeEventListener?.("connection:close", this.onConnectionClose);
    if (canAttemptNetwork(this.activity)) {
      const options = this.rendezvousOptions();
      await Promise.allSettled(
        registered.map((relay) =>
          unregisterFromRendezvous(node, relay, this.topic(), options)
        )
      );
    }
    await this.closeListeners(this.relayListeners(node));
    this.relayListenersByAddress.clear();
    await this.clearRelayKeepAlive(node, relays);
    await this.closeRelayConnections(relays);
    this.relayPeers.clear();
  }

  setActivity(activity: NetworkActivity): void {
    if (activity === this.activity) return;
    const wasAvailable = canAttemptNetwork(this.activity);
    this.activity = activity;
    const isAvailable = canAttemptNetwork(activity);
    if (!isAvailable) {
      if (this.rendezvousTimer) clearTimeout(this.rendezvousTimer);
      this.rendezvousTimer = null;
    } else if (!wasAvailable) {
      for (const retry of this.reservationRetries.values())
        retry.at = Date.now();
      this.triggerRendezvous(this.generation);
    }
    this.armReservationRepair(this.generation);
  }

  reachabilityUpdated(): void {
    this.armReservationRepair(this.generation);
    this.triggerRendezvous(this.generation);
  }

  private queueReachabilityUpdate(): void {
    // The transport updates its announced addresses after the store emits.
    const generation = this.generation;
    queueMicrotask(() => {
      if (this.isCurrent(generation)) this.reachabilityUpdated();
    });
  }

  private readonly onReservationChanged = (event: any): void => {
    const detail = event?.detail;
    if (
      detail?.details?.type === "configured" &&
      this.relays.some((relay) => relay.endsWith(`/p2p/${detail.relay}`))
    )
      this.queueReachabilityUpdate();
  };

  async lookupPeer(
    peerId: string,
    accept: (peer: string, record: Uint8Array) => Promise<boolean>,
    signal?: AbortSignal
  ): Promise<void> {
    const node = this.node;
    const generation = this.generation;
    if (!node) return;
    for (const relay of this.relays) {
      if (
        !this.isCurrent(generation) ||
        !canAttemptNetwork(this.activity) ||
        signal?.aborted
      )
        return;
      let records: Awaited<ReturnType<typeof lookupRendezvousPeer>> = [];
      try {
        records = await lookupRendezvousPeer(
          node,
          relay,
          this.topic(),
          peerId,
          this.rendezvousOptions(signal)
        );
      } catch (error) {
        log.debug("Rendezvous lookup relay unavailable", {
          peerId,
          relay,
          error: (error as Error)?.message,
        });
        continue;
      }
      for (const record of records) {
        if (
          !this.isCurrent(generation) ||
          !canAttemptNetwork(this.activity) ||
          signal?.aborted
        )
          return;
        if (await accept(record.peer, record.signedPeerRecord)) return;
      }
    }
  }

  private isCurrent(generation: number): boolean {
    return this.node !== null && this.generation === generation;
  }

  private topic(): string {
    return this.options.rendezvousTopic ?? "clipp";
  }

  private dialOptions(signal?: AbortSignal): {
    runOnLimitedConnection: true;
    signal?: AbortSignal;
  } {
    return networkDialOptions(signal, this.options.dialTimeoutMs);
  }

  private rendezvousOptions(signal?: AbortSignal) {
    return {
      timeoutMs:
        this.options.rendezvousTimeoutMs ??
        this.options.dialTimeoutMs ??
        12_000,
      dialOptions: this.dialOptions(signal),
      signal,
      log: () => log.debug("Rendezvous client diagnostic"),
    };
  }

  private async connectRelays(
    node: any,
    relays: string[],
    generation: number
  ): Promise<void> {
    for (const addr of relays) {
      if (!this.isCurrent(generation) || !canAttemptNetwork(this.activity))
        return;
      try {
        const existingConnections = this.connectionSnapshot(node);
        const target = ensureLegacyMultiaddrApi(multiaddr(addr));
        const connection = await log.observeConnectionDial<any>(
          "relay-startup",
          () => node.dial(target, this.dialOptions())
        );
        const owned = this.isNewConnection(connection, existingConnections);
        if (!this.isCurrent(generation)) {
          if (owned) await this.closeConnection(connection);
          return;
        }
        if (connection?.remotePeer)
          this.relayPeers.set(addr, connection.remotePeer);
        if (owned) this.rememberConnection(addr, connection);
      } catch (err: any) {
        log.warn("Relay dial failed", { addr, error: err?.message || err });
      }
    }
  }

  private connectionSnapshot(node: any): {
    references: Set<any>;
    ids: Set<any>;
  } {
    const references = new Set<any>(node.getConnections?.() ?? []);
    const ids = new Set(
      [...references]
        .map((connection) => connection?.id)
        .filter((id) => id != null)
    );
    return { references, ids };
  }

  private isNewConnection(
    connection: any,
    before: { references: Set<any>; ids: Set<any> }
  ): boolean {
    return (
      Boolean(connection) &&
      !before.references.has(connection) &&
      (connection.id == null || !before.ids.has(connection.id))
    );
  }

  private rememberConnection(relay: string, connection: any): void {
    const connections = this.ownedConnections.get(relay) ?? new Set<any>();
    connections.add(connection);
    this.ownedConnections.set(relay, connections);
  }

  private readonly onConnectionClose = (event: any): void => {
    const closed = event?.detail;
    let relayLost = false;
    for (const [relay, connections] of this.ownedConnections) {
      for (const connection of connections) {
        if (
          connection === closed ||
          (closed?.id != null && connection?.id === closed.id)
        ) {
          connections.delete(connection);
        }
      }
      if (connections.size === 0) {
        this.ownedConnections.delete(relay);
        relayLost = true;
      }
    }
    if (relayLost) this.queueReachabilityUpdate();
  };

  private async clearRelayKeepAlive(
    node: any,
    relays: string[]
  ): Promise<void> {
    const results = await Promise.allSettled(
      relays.map(async (relay) => {
        const peer = this.relayPeers.get(relay);
        if (!peer) return;
        await node.peerStore?.merge?.(peer, {
          tags: { "keep-alive-circuit-relay": undefined },
        });
      })
    );
    if (results.some((result) => result.status === "rejected")) {
      log.warn("Relay keep-alive tag removal failed during shutdown");
    }
  }

  private relayReservationStore(node: any): any {
    const transport = node.components?.transportManager
      ?.getTransports?.()
      ?.find(
        (candidate: any) =>
          candidate?.[Symbol.toStringTag] ===
          "@libp2p/circuit-relay-v2-transport"
      );
    return transport?.reservationStore;
  }

  private hasReservation(relay: string): boolean {
    const prefix = `${relay.replace(/\/+$/, "")}/p2p-circuit`;
    // An advertised circuit can contain the resolved IP rather than the
    // configured DNS address. Both represent the same reservation owner.
    const peer = relay.replace(/\/+$/, "").split("/p2p/").pop();
    const circuit = `/p2p/${peer}/p2p-circuit`;
    return this.selfMultiaddrs().some(
      (address) =>
        address.startsWith(prefix) ||
        address.endsWith(circuit) ||
        address.includes(`${circuit}/`)
    );
  }

  private armReservationRepair(generation: number): void {
    if (this.reservationTimer) clearTimeout(this.reservationTimer);
    this.reservationTimer = null;
    if (
      !this.isCurrent(generation) ||
      !canAttemptNetwork(this.activity) ||
      this.options.enableRelayReservations === false ||
      this.reservationWork
    )
      return;
    let next = Infinity;
    for (const relay of this.relays) {
      if (this.hasReservation(relay)) this.reservationRetries.delete(relay);
      else
        next = Math.min(
          next,
          this.reservationRetries.get(relay)?.at ?? Date.now()
        );
    }
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(
      () => {
        if (this.reservationTimer !== timer) return;
        this.reservationTimer = null;
        if (Date.now() < next) this.armReservationRepair(generation);
        else void this.ensureReservations(generation);
      },
      Math.ceil(Math.max(0, next - Date.now()))
    );
    this.reservationTimer = timer;
  }

  private ensureReservations(
    generation: number,
    trigger: NetworkTrigger = "reservation-timer"
  ): Promise<void> {
    log.observeNetworkWork("Relay reservation check", trigger, "checked");
    if (this.reservationWork) return this.reservationWork;
    if (
      !this.isCurrent(generation) ||
      !canAttemptNetwork(this.activity) ||
      this.options.enableRelayReservations === false
    )
      return Promise.resolve();
    const missing = this.relays.filter(
      (relay) =>
        !this.hasReservation(relay) &&
        (this.reservationRetries.get(relay)?.at ?? 0) <= Date.now()
    );
    if (!missing.length) return Promise.resolve();

    const work = this.runEnsureReservations(generation, missing, trigger);
    this.reservationWork = work;
    void work.finally(() => {
      if (!this.isCurrent(generation) || this.reservationWork !== work) return;
      this.reservationWork = null;
      for (const relay of missing) {
        if (this.hasReservation(relay)) {
          this.reservationRetries.delete(relay);
          continue;
        }
        const failures = this.reservationRetries.get(relay)?.failures ?? 0;
        const base = this.options.relayReservationRetryMs ?? 15_000;
        const quietFactor = this.activity === "quiet" ? 2 : 1;
        const delay = Math.min(
          900_000,
          base * quietFactor * 2 ** Math.min(failures, 8)
        );
        this.reservationRetries.set(relay, {
          failures: failures + 1,
          at: Date.now() + delay,
        });
      }
      this.armReservationRepair(generation);
    });
    return work;
  }

  private async runEnsureReservations(
    generation: number,
    missing: string[],
    trigger: NetworkTrigger
  ): Promise<void> {
    const node = this.node;
    const manager = node.components?.transportManager;
    if (typeof manager?.listen !== "function") {
      log.observeNetworkWork(
        "Relay reservation check",
        trigger,
        "transport_unavailable"
      );
      log.debug(
        "Relay reservation retry skipped: transport manager unavailable"
      );
      return;
    }
    const circuitAddrs = missing.map(
      (relay) => `${relay.replace(/\/+$/, "")}/p2p-circuit`
    );
    const startedAt = performance.now();
    log.observeNetworkWork("Relay reservation check", trigger, "attempted");
    try {
      log.debug("Ensuring relay reservations", { relays: circuitAddrs });
      const activeListeners = new Set(this.relayListeners(node));
      for (const [relay, listener] of this.relayListenersByAddress) {
        if (!activeListeners.has(listener))
          this.relayListenersByAddress.delete(relay);
      }
      const newRelays = missing.filter(
        (relay) => !this.relayListenersByAddress.has(relay)
      );
      const retryListeners = missing.flatMap((relay) => {
        const listener = this.relayListenersByAddress.get(relay);
        return listener ? [{ relay, listener }] : [];
      });
      const beforeListeners = new Set(this.relayListeners(node));
      const beforeConnections = new Map(
        missing.map((relay) => [relay, this.connectionSnapshot(node)])
      );
      const opened = new Map<string, Set<any>>();
      const peers = new Map<string, any>();
      const store = this.relayReservationStore(node);
      const onReservation = (event: any) => {
        const { relay: peer, details } = event?.detail ?? {};
        const relay = missing.find(
          (candidate) => candidate.split("/p2p/").pop() === peer?.toString?.()
        );
        if (
          !relay ||
          details?.type !== "configured" ||
          details.connection == null
        )
          return;
        peers.set(relay, peer);
        const before = beforeConnections.get(relay);
        const connection = (node.getConnections?.() ?? []).find(
          (candidate: any) => candidate?.id === details.connection
        );
        if (before && connection && this.isNewConnection(connection, before)) {
          const relayConnections = opened.get(relay) ?? new Set();
          relayConnections.add(connection);
          opened.set(relay, relayConnections);
        }
      };
      store?.addEventListener?.("relay:created-reservation", onReservation);
      let listenError: unknown;
      try {
        if (newRelays.length > 0) {
          await manager.listen(
            newRelays.map((relay) =>
              ensureLegacyMultiaddrApi(
                multiaddr(`${relay.replace(/\/+$/, "")}/p2p-circuit`)
              )
            )
          );
        }
        await Promise.all(
          canAttemptNetwork(this.activity) && this.isCurrent(generation)
            ? retryListeners.map(({ relay, listener }) =>
                listener.listen(
                  ensureLegacyMultiaddrApi(
                    multiaddr(`${relay.replace(/\/+$/, "")}/p2p-circuit`)
                  )
                )
              )
            : []
        );
      } catch (error) {
        listenError = error;
      } finally {
        store?.removeEventListener?.(
          "relay:created-reservation",
          onReservation
        );
      }
      const created = this.relayListeners(node).filter(
        (listener) => !beforeListeners.has(listener)
      );
      if (!this.isCurrent(generation)) {
        await this.closeListeners([
          ...created,
          ...retryListeners.map(({ listener }) => listener),
        ]);
        for (const peer of peers.values()) {
          await node.peerStore?.merge?.(peer, {
            tags: { "keep-alive-circuit-relay": undefined },
          });
        }
        for (const connections of opened.values()) {
          await Promise.all(
            [...connections].map((connection) =>
              this.closeConnection(connection)
            )
          );
        }
        return;
      }
      newRelays.forEach((relay, index) => {
        if (created[index])
          this.relayListenersByAddress.set(relay, created[index]);
      });
      for (const [relay, peer] of peers) this.relayPeers.set(relay, peer);
      for (const [relay, connections] of opened) {
        for (const connection of connections)
          this.rememberConnection(relay, connection);
      }
      if (listenError) throw listenError;
      const stillMissing = missing.filter(
        (relay) => !this.hasReservation(relay)
      );
      log.observeNetworkWork(
        "Relay reservation check",
        trigger,
        stillMissing.length ? "failed" : "reserved",
        { elapsedMs: Math.round(performance.now() - startedAt) }
      );
      if (stillMissing.length > 0) {
        log.debug("Relay reservation did not produce all circuit addresses", {
          relays: stillMissing,
        });
      } else {
        log.debug("Relay reservation address available", {
          selfAddrs: this.selfMultiaddrs(),
        });
      }
      this.reachabilityChanged();
    } catch (err: any) {
      log.observeNetworkWork("Relay reservation check", trigger, "failed", {
        elapsedMs: Math.round(performance.now() - startedAt),
      });
      log.debug("Relay reservation retry failed", {
        relays: circuitAddrs,
        error: err?.message || err,
      });
    }
  }

  private relayListeners(node: any): any[] {
    return (node.components?.transportManager?.getListeners?.() ?? []).filter(
      (listener: any) =>
        listener?.constructor?.name === "CircuitRelayTransportListener"
    );
  }

  private async closeListeners(listeners: any[]): Promise<void> {
    await Promise.all(
      listeners.map(async (listener) => {
        if (this.closedListeners.has(listener)) return;
        this.closedListeners.add(listener);
        try {
          await listener.close?.();
        } catch {
          /* best effort */
        }
      })
    );
  }

  private async closeRelayConnections(relays: string[]): Promise<void> {
    const toClose = new Set<any>();
    for (const relay of relays) {
      for (const connection of this.ownedConnections.get(relay) ?? [])
        toClose.add(connection);
      this.ownedConnections.delete(relay);
    }
    await Promise.all(
      [...toClose].map((connection) => this.closeConnection(connection))
    );
  }

  private async closeConnection(connection: any): Promise<void> {
    try {
      await connection.close?.();
    } catch {
      /* best effort */
    }
  }

  private triggerRendezvous(generation: number): void {
    if (
      !this.isCurrent(generation) ||
      !this.ready ||
      !this.node?.peerId?.toString?.() ||
      !canAttemptNetwork(this.activity) ||
      this.options.enableRendezvous === false ||
      this.relays.length === 0
    )
      return;
    if (this.rendezvousTimer) clearTimeout(this.rendezvousTimer);
    this.rendezvousTimer = null;
    const reachability = [...new Set(this.selfMultiaddrs())].sort().join("\n");
    const changed = reachability !== this.lastReachability;
    this.lastReachability = reachability;
    if (changed) {
      for (const [relay, schedule] of this.rendezvousSchedule) {
        if (schedule.failures === 0 || !this.hasReservation(relay))
          this.rendezvousSchedule.delete(relay);
      }
    }
    if (this.rendezvousRunning) {
      this.rendezvousPending ||= changed;
      return;
    }
    const now = Date.now();
    const targets = this.relays.filter((relay) =>
      this.hasReservation(relay)
        ? (this.rendezvousSchedule.get(relay)?.at ?? 0) <= now
        : this.registered.has(relay)
    );
    if (!targets.length) {
      const next = Math.min(
        ...this.relays
          .filter((relay) => this.hasReservation(relay))
          .map((relay) => this.rendezvousSchedule.get(relay)?.at ?? now)
      );
      if (!Number.isFinite(next)) return;
      const timer = setTimeout(
        () => {
          if (this.rendezvousTimer !== timer) return;
          this.rendezvousTimer = null;
          this.triggerRendezvous(generation);
        },
        Math.ceil(Math.max(0, next - now))
      );
      this.rendezvousTimer = timer;
      return;
    }
    this.rendezvousRunning = true;
    void this.runRendezvous(generation, targets).finally(() => {
      if (!this.isCurrent(generation)) return;
      this.rendezvousRunning = false;
      if (this.rendezvousPending) {
        this.rendezvousPending = false;
        // Re-evaluate an address change that occurred while signing or writing
        // the previous record, with failed relays retaining their deadlines.
        this.lastReachability = undefined;
      }
      this.triggerRendezvous(generation);
    });
  }

  private async runRendezvous(
    generation: number,
    targets: string[]
  ): Promise<void> {
    const node = this.node;
    if (!node?.peerId?.toString?.()) return;
    let signedRecord: Promise<Uint8Array> | undefined;
    await Promise.all(
      targets.map(async (relay) => {
        try {
          if (!this.isCurrent(generation) || !canAttemptNetwork(this.activity))
            return;
          if (!this.hasReservation(relay)) {
            this.rendezvousSchedule.delete(relay);
            if (this.registered.delete(relay))
              await unregisterFromRendezvous(
                node,
                relay,
                this.topic(),
                this.rendezvousOptions()
              );
            return;
          }

          const record = await (signedRecord ??= this.signedPeerRecord());
          if (!this.isCurrent(generation) || !canAttemptNetwork(this.activity))
            return;
          const registered = await registerOnRendezvous(
            node,
            relay,
            this.topic(),
            record,
            this.rendezvousOptions()
          );
          if (!this.isCurrent(generation)) {
            if (
              registered &&
              !this.relays.includes(relay) &&
              canAttemptNetwork(this.activity)
            )
              await unregisterFromRendezvous(
                node,
                relay,
                this.topic(),
                this.rendezvousOptions()
              );
            return;
          }
          if (!registered) throw new Error("rendezvous_registration_failed");

          this.registered.add(relay);
          const interval = this.options.rendezvousIntervalMs ?? 30_000;
          const delay = Math.max(
            1_000,
            Math.round(interval * (0.8 + Math.random() * 0.4))
          );
          this.rendezvousSchedule.set(relay, {
            at: Date.now() + delay,
            failures: 0,
          });
        } catch (error) {
          if (!this.isCurrent(generation)) return;
          const failures = this.rendezvousSchedule.get(relay)?.failures ?? 0;
          const delay = Math.min(900_000, 5_000 * 2 ** Math.min(failures, 8));
          this.rendezvousSchedule.set(relay, {
            at: Date.now() + delay,
            failures: failures + 1,
          });
          log.debug("Rendezvous registration failed", {
            relay,
            error: (error as Error)?.message,
          });
        }
      })
    );
  }
}
