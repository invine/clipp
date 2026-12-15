import {
  combineNetworkSignals,
  networkDialOptions,
} from "./networkActivity.js";
import { createClipboardNode } from "./node.js";
import { multiaddr } from "@multiformats/multiaddr";
import { EventBus } from "./events.js";
import { toU8 } from "./bytes.js";
import {
  closeMessageStream,
  guardMessageStream,
  writeMessageStream,
} from "./messageStream.js";
import {
  CLIP_PROTOCOL,
  HISTORY_PROTOCOL,
  HISTORY_REQUEST_PROTOCOL,
  HISTORY_STREAM_IDLE_TIMEOUT_MS,
  isHistoryProtocol,
} from "./protocol.js";
import {
  decodeLiveClipFrame,
  LIVE_CLIP_MAX_FRAME_BYTES,
} from "../protocols/liveClip.js";
import {
  inspectPairingFrame,
  PAIRING_MAX_FRAME_BYTES,
  PAIRING_PROTOCOL,
} from "../pairing/protocol.js";
import {
  decodeMembershipFrame,
  MEMBERSHIP_MAX_FRAME_BYTES,
  MEMBERSHIP_PROTOCOL,
} from "../membership/reconciliation.js";
import { createPairingRejectionReporter } from "../pairing/diagnostics.js";
import {
  ensureLegacyMultiaddrApi,
  getPeerIdFromMultiaddr,
} from "./multiaddrCompat.js";
import {
  consumeOrMatchSignedPeerRecord,
  newerVerifiedSignedPeerRecord,
  peerAddressPath,
  peerDialTargets,
  type SignedPeerRecordPersistence,
} from "./peerRecords.js";
import type { NetworkActivity } from "./networkActivity.js";
import { RelayLifecycle } from "./relayLifecycle.js";
import { createManagedRelayHost } from "./managedRelayHost.js";
import type {
  MessagingTransport,
  MessageHandler,
  MessageStreamHandler,
  PeerConnectionInfo,
  PeerConnectionPath,
  RelayConnectionInfo,
  StreamSendOptions,
  StreamingMessagingTransport,
} from "../messaging/transport.js";
import * as log from "../logger.js";
import type { NetworkTrigger } from "../runtime/troubleshootingNetwork.js";
import { clipDeliveryElapsed } from "../runtime/clipDeliveryDiagnostics.js";

type Libp2pNode = any;
const DEFAULT_APPLICATION_STREAM_IDLE_TIMEOUT_MS = 30_000;

function concatBytes(parts: Uint8Array[], size: number): Uint8Array {
  const result = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export type Libp2pMessagingOptions = {
  peerId?: any;
  privateKey?: any;
  bootstrapList?: string[];
  relayAddresses?: string[];
  enableWebRTCDirect?: boolean;
  enableDCUtR?: boolean;
  /** Report discovery to the paired connection owner instead of dialing it here. */
  schedulePeerDiscovery?: boolean;
  onDCUtRAttempt?: (peerId: string) => void;
  dcutrTimeoutMs?: number;
  dcutrRetries?: number;
  enableTcp?: boolean;
  enableWebSocketListener?: boolean;
  nativeListenInterface?: "127.0.0.1";
  enableMdns?: boolean;
  enableRelayReservations?: boolean;
  dialTimeoutMs?: number;
  enableRendezvous?: boolean;
  rendezvousTopic?: string;
  rendezvousIntervalMs?: number;
  rendezvousTimeoutMs?: number;
  relayReservationRetryMs?: number;
  liveClipMaxFrameBytes?: number;
  liveClipStreamIdleTimeoutMs?: number;
  historyStreamIdleTimeoutMs?: number;
  allowInsecureBrowserDials?: boolean;
  relayOnly?: { isRelayPeer(peerId: string, address: string): boolean };
  signedPeerRecordPersistence?: SignedPeerRecordPersistence;
  isPeerKnown?(peerId: string): Promise<boolean>;
  isPeerRevoked?(peerId: string): Promise<boolean>;
};

type PeerDialClaim = {
  node: Libp2pNode;
  signal?: AbortSignal;
  joined: PeerDialClaim[];
  queued: boolean;
  settled: boolean;
  accepted?: unknown;
};

type PeerConnectionDescription = {
  peerId: string | null;
  addr: string | null;
  path: PeerConnectionPath;
  direction?: string;
  status?: string;
  streams?: number;
};

class Libp2pMessagingTransport implements MessagingTransport {
  private node: Libp2pNode | null = null;
  private managedHost: ReturnType<typeof createManagedRelayHost> | null = null;
  private readonly peerDialClaims = new Map<string, Set<PeerDialClaim>>();
  private started = false;
  private lastSelfMultiaddrsKey: string | null = null;
  private cachedSignedPeerRecord: Uint8Array | null = null;
  private cachedSignedPeerRecordMultiaddrsKey: string | null = null;
  private selfPeerRecordDirty = false;
  private readonly persistedPeerRecords = new Map<string, Uint8Array>();
  private readonly forgottenPeerIds = new Set<string>();
  private peerRecordWrite: Promise<void> = Promise.resolve();

  private readonly handlersByProtocol = new Map<string, MessageHandler[]>();
  private readonly streamHandlersByProtocol = new Map<
    string,
    MessageStreamHandler
  >();
  private readonly connectBus = new EventBus<string>();
  private readonly disconnectBus = new EventBus<string>();
  private readonly relayConnectionBus = new EventBus<void>();
  private readonly selfPeerUpdateBus = new EventBus<string[]>();

  private readonly relayPeerIds: Set<string>;
  private readonly relayAddrSet: Set<string>;
  private readonly relayReleaseTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly discoveryDialing = new Set<string>();
  private readonly peerDiscoveryBus = new EventBus<{
    peerId: string;
    targets: string[];
  }>();
  private readonly connectedPeerIds = new Set<string>();
  private readonly observedConnectionPaths = new Map<
    string,
    Set<PeerConnectionPath>
  >();
  private readonly relayDialPeerIds = new Set<string>();
  private readonly relayUpgradeLoggedPeerIds = new Set<string>();
  private relayAddressEligibility: (addresses: string[]) => string[] = (
    addresses
  ) => addresses;
  private readonly relayLifecycle: RelayLifecycle;
  private relayActivity: NetworkActivity = "active";
  private readonly reportPairingRejection = createPairingRejectionReporter({
    emit: (diagnostic) => log.warn(diagnostic.event, diagnostic),
  });

  constructor(private readonly opts: Libp2pMessagingOptions = {}) {
    this.relayPeerIds = buildRelayPeerIdSet(opts.relayAddresses || []);
    this.relayAddrSet = new Set((opts.relayAddresses || []).map(String));
    this.relayLifecycle = new RelayLifecycle(
      opts,
      () => this.selfMultiaddrs(),
      () => this.getSignedPeerRecord(),
      () => this.handleSelfReachabilityChanged()
    );
  }

  private applicationStreamPolicy(
    protocol: string,
    idleTimeoutOverride?: number
  ): {
    enforceProgressTimeout: boolean;
    idleTimeoutMs: number;
    timeoutError: Error;
  } {
    const history = isHistoryProtocol(protocol);
    return {
      enforceProgressTimeout: history,
      idleTimeoutMs:
        idleTimeoutOverride ??
        (history
          ? (this.opts.historyStreamIdleTimeoutMs ??
            HISTORY_STREAM_IDLE_TIMEOUT_MS)
          : (this.opts.liveClipStreamIdleTimeoutMs ??
            DEFAULT_APPLICATION_STREAM_IDLE_TIMEOUT_MS)),
      timeoutError: applicationStreamTimeoutError(protocol),
    };
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.node = await createClipboardNode({
      peerId: this.opts.peerId,
      privateKey: this.opts.privateKey,
      bootstrapList: this.opts.bootstrapList,
      relayAddresses: this.opts.relayAddresses,
      enableWebRTCDirect: this.opts.enableWebRTCDirect,
      enableDCUtR: this.opts.enableDCUtR,
      onDCUtRAttempt: this.opts.onDCUtRAttempt,
      canUpgradeRelayConnection: () => this.relayActivity === "active",
      dcutrTimeoutMs: this.opts.dcutrTimeoutMs,
      dcutrRetries: this.opts.dcutrRetries,
      enableTcp: this.opts.enableTcp,
      enableWebSocketListener: this.opts.enableWebSocketListener,
      nativeListenInterface: this.opts.nativeListenInterface,
      enableMdns: this.opts.enableMdns,
      // RelayLifecycle owns reservation listening after the host starts.
      enableRelayReservations: false,
      allowInsecureBrowserDials: this.opts.allowInsecureBrowserDials,
      relayOnly: this.opts.relayOnly,
    });

    this.node.addEventListener("peer:connect", (evt: any) => {
      const detail = evt?.detail;
      const peerId = safePeerId(detail?.remotePeer ?? detail?.peer ?? detail);
      if (!peerId) return;
      if (this.isRelayConnection(detail)) {
        this.relayConnectionBus.emit();
        return;
      }
      this.markPeerConnected(peerId);
    });
    this.node.addEventListener("peer:disconnect", (evt: any) => {
      const detail = evt?.detail;
      const peerId = safePeerId(detail?.remotePeer ?? detail?.peer ?? detail);
      if (!peerId) return;
      if (this.isRelayConnection(detail)) {
        this.relayConnectionBus.emit();
        queueMicrotask(() => this.handleSelfReachabilityChanged());
        return;
      }
      this.markPeerDisconnected(peerId);
    });
    this.node.addEventListener("self:peer:update", () => {
      this.handleSelfReachabilityChanged();
    });
    this.node.addEventListener("peer:discovery", (evt: any) => {
      void this.handleDiscoveredPeer(evt?.detail);
    });
    this.node.addEventListener("connection:open", (evt: any) => {
      const detail = evt?.detail;
      if (this.isRelayConnection(detail)) {
        this.relayConnectionBus.emit();
        return;
      }
      this.observePeerConnection(detail, "connection:open");
    });
    this.node.addEventListener("connection:close", (evt: any) => {
      const detail = evt?.detail;
      if (this.isRelayConnection(detail)) {
        this.relayConnectionBus.emit();
        return;
      }
      this.logPeerConnectionClosed(detail);
    });

    const handler = (protocol: string) => this.handleIncoming(protocol);
    this.node.handle(CLIP_PROTOCOL, handler(CLIP_PROTOCOL), {
      runOnLimitedConnection: true,
    });
    this.node.handle(PAIRING_PROTOCOL, handler(PAIRING_PROTOCOL), {
      runOnLimitedConnection: true,
    });
    this.node.handle(MEMBERSHIP_PROTOCOL, handler(MEMBERSHIP_PROTOCOL), {
      runOnLimitedConnection: true,
    });
    this.node.handle(HISTORY_PROTOCOL, handler(HISTORY_PROTOCOL), {
      runOnLimitedConnection: true,
    });
    this.node.handle(
      HISTORY_REQUEST_PROTOCOL,
      handler(HISTORY_REQUEST_PROTOCOL),
      { runOnLimitedConnection: true }
    );

    await this.node.start();
    this.started = true;
    await this.restorePeerRecords();

    await this.relayLifecycle.start(this.node, this.opts.relayAddresses || []);
    this.emitSelfPeerUpdate();

    log.info("Messaging transport started");
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    for (const timer of this.relayReleaseTimers.values()) clearTimeout(timer);
    this.relayReleaseTimers.clear();
    await this.relayLifecycle.stop();
    await this.node?.stop?.();
    this.node = null;
    this.managedHost = null;
    this.started = false;
    this.connectedPeerIds.clear();
    this.observedConnectionPaths.clear();
    this.relayDialPeerIds.clear();
    this.relayUpgradeLoggedPeerIds.clear();
    this.cachedSignedPeerRecordMultiaddrsKey = null;
    this.selfPeerRecordDirty = false;
    log.info("Messaging transport stopped");
  }

  managedRelayHost(
    onConnectionClosed?: Parameters<typeof createManagedRelayHost>[2]
  ): ReturnType<typeof createManagedRelayHost> {
    if (!this.node || !this.started) throw new Error("messaging_not_started");
    if (!this.managedHost) {
      this.managedHost = createManagedRelayHost(
        this.node,
        () => this.getSignedPeerRecord(),
        onConnectionClosed
      );
      this.managedHost.setActivity(this.relayActivity);
    }
    return this.managedHost;
  }

  setRelayActivity(activity: NetworkActivity): void {
    this.relayActivity = activity;
    this.relayLifecycle.setActivity(activity);
    this.managedHost?.setActivity(activity);
  }

  /** Restricts circuit routes to relays currently owned by the runtime controller. */
  setEligibleDialAddresses(filter: (addresses: string[]) => string[]): void {
    this.relayAddressEligibility = filter;
  }

  private eligibleDialAddresses(addresses: string[]): string[] {
    const allowed = new Set(this.relayAddressEligibility([...addresses]));
    return addresses.filter((address) => allowed.has(address));
  }

  async send(
    protocol: string,
    target: string,
    data: Uint8Array
  ): Promise<void> {
    if (!this.node || !this.started) {
      throw new Error("messaging_not_started");
    }

    const peerId = await this.targetPeerId(target);
    const context = {
      protocol,
      target,
      peerId,
      targetPath: connectionPathForAddr(target),
      bytes: data?.length ?? 0,
    };
    log.debug("Messaging send requested", context);

    const isLiveClip = protocol === CLIP_PROTOCOL;
    const sendStarted = isLiveClip ? performance.now() : undefined;
    try {
      const idleTimeoutMs =
        this.opts.liveClipStreamIdleTimeoutMs ??
        DEFAULT_APPLICATION_STREAM_IDLE_TIMEOUT_MS;
      const opening = this.openStream(protocol, target);
      const stream = guardMessageStream(
        isLiveClip
          ? await openApplicationStreamWithTimeout(
              opening,
              idleTimeoutMs,
              applicationStreamTimeoutError(protocol)
            )
          : await opening
      );

      if (isLiveClip) {
        await applicationStreamOperationWithTimeout(
          writeMessageStream(stream, data),
          idleTimeoutMs,
          stream,
          applicationStreamTimeoutError(protocol)
        );
        await applicationStreamOperationWithTimeout(
          closeMessageStream(stream, { ignoreClosedDataChannel: true }),
          idleTimeoutMs,
          stream,
          applicationStreamTimeoutError(protocol)
        );
      } else {
        await writeMessageStream(stream, data);
        await closeMessageStream(stream, { ignoreClosedDataChannel: true });
      }
      if (peerId)
        this.logPeerConnectionSnapshot(peerId, "send completed", context);
      log.debug("Messaging send completed", context);
      if (sendStarted !== undefined)
        log.info("Clip transport stream", {
          deliveryPath: "live",
          deliveryOutcome: "send-completed",
          remoteReceipt: "unknown",
          elapsedMs: clipDeliveryElapsed(sendStarted),
        });
    } catch (err: any) {
      if (sendStarted !== undefined)
        log.warn("Clip transport stream", {
          deliveryPath: "live",
          deliveryOutcome: "send-failed",
          remoteReceipt: "unknown",
          elapsedMs: clipDeliveryElapsed(sendStarted),
        });
      log.warn("Messaging send failed", {
        ...context,
        failure: err instanceof Error ? err : new Error(String(err)),
      });
      throw err;
    }
  }

  async sendStream(
    protocol: string,
    target: string,
    frames: AsyncIterable<Uint8Array>,
    options?: StreamSendOptions
  ): Promise<void> {
    if (!this.node || !this.started) throw new Error("messaging_not_started");
    const peerId = await this.targetPeerId(target);
    const context = { protocol, target, peerId };
    const policy = this.applicationStreamPolicy(
      protocol,
      options?.idleTimeoutMs
    );
    let stream: any;
    const sendStarted =
      protocol === HISTORY_PROTOCOL ? performance.now() : undefined;
    try {
      const opening = this.openStream(protocol, target);
      stream = guardMessageStream(
        policy.enforceProgressTimeout || options?.signal
          ? await openApplicationStreamWithTimeout(
              opening,
              policy.idleTimeoutMs,
              policy.timeoutError,
              options?.signal
            )
          : await opening
      );
      const iterator = frames[Symbol.asyncIterator]();
      let iteratorCompleted = false;
      try {
        for (;;) {
          const next =
            policy.enforceProgressTimeout || options?.signal
              ? await applicationStreamOperationWithTimeout(
                  iterator.next(),
                  policy.idleTimeoutMs,
                  stream,
                  policy.timeoutError,
                  options?.signal
                )
              : await iterator.next();
          if (next.done) {
            iteratorCompleted = true;
            break;
          }
          const frame = next.value;
          if (!(frame instanceof Uint8Array) || frame.length === 0)
            throw new Error("invalid_stream_frame");
          if (policy.enforceProgressTimeout || options?.signal) {
            await applicationStreamOperationWithTimeout(
              writeMessageStream(stream, frame),
              policy.idleTimeoutMs,
              stream,
              policy.timeoutError,
              options?.signal
            );
          } else {
            await writeMessageStream(stream, frame);
          }
        }
      } finally {
        const returning = iterator.return?.();
        if (returning) {
          if (iteratorCompleted) await returning.catch(() => undefined);
          else void returning.catch(() => undefined);
        }
      }
      if (policy.enforceProgressTimeout || options?.signal) {
        await applicationStreamOperationWithTimeout(
          closeMessageStream(stream, { ignoreClosedDataChannel: true }),
          policy.idleTimeoutMs,
          stream,
          policy.timeoutError,
          options?.signal
        );
      } else {
        await closeMessageStream(stream, { ignoreClosedDataChannel: true });
      }
      if (sendStarted !== undefined)
        log.info("Clip transport stream", {
          deliveryPath: "history",
          deliveryOutcome: "send-completed",
          remoteReceipt: "unknown",
          elapsedMs: clipDeliveryElapsed(sendStarted),
        });
    } catch (err: any) {
      if (sendStarted !== undefined)
        log.warn("Clip transport stream", {
          deliveryPath: "history",
          deliveryOutcome: "send-failed",
          remoteReceipt: "unknown",
          elapsedMs: clipDeliveryElapsed(sendStarted),
        });
      const failure = err instanceof Error ? err : new Error(String(err));
      abortMessageStream(stream, failure);
      void closeMessageStream(stream, { ignoreClosedDataChannel: true }).catch(
        () => undefined
      );
      log.warn("Messaging stream send failed", {
        ...context,
        failure,
      });
      throw err;
    }
  }

  async connect(
    target: string,
    signal?: AbortSignal,
    trigger: NetworkTrigger = "requested"
  ): Promise<void> {
    if (!this.node || !this.started) {
      log.observeNetworkWork(
        "Network work deferred",
        trigger,
        "transport_unavailable"
      );
      throw new Error("messaging_not_started");
    }
    if (!target || typeof target !== "string") {
      throw new Error("invalid_target");
    }

    const node = this.node;
    const peerId = await this.targetPeerId(target);
    const assertEligible = async () => {
      if (
        signal &&
        peerId &&
        this.opts.isPeerKnown &&
        !(await this.opts.isPeerKnown(peerId))
      )
        throw new Error("peer_not_active");
      signal?.throwIfAborted();
      if (!this.started || this.node !== node)
        throw new Error("messaging_not_started");
    };
    await assertEligible();
    const targetPath = connectionPathForAddr(target);
    const dialContext = {
      peerId,
      target,
      targetPath,
      viaRelay: targetPath === "relay",
    };
    log.debug("Peer dial requested", dialContext);
    if (peerId && targetPath === "relay") {
      this.relayDialPeerIds.add(peerId);
    }

    const existing = peerId ? this.peerConnectionSummary(peerId) : null;
    if (peerId && existing && (existing.hasDirect || targetPath !== "direct")) {
      log.observeNetworkWork(
        "Network work deferred",
        trigger,
        "already_connected"
      );
      this.logPeerConnectionSnapshot(
        peerId,
        "dial skipped: already connected",
        dialContext
      );
      this.markPeerConnected(peerId, true);
      return;
    }

    const dial = async (
      address: Parameters<Libp2pNode["dial"]>[0],
      force = false
    ) => {
      await assertEligible();
      const existingConnections = new Set(node.getConnections());
      const claim: PeerDialClaim = {
        node,
        signal,
        joined: [],
        queued: false,
        settled: false,
      };
      const claims = peerId
        ? (this.peerDialClaims.get(peerId) ?? new Set<PeerDialClaim>())
        : undefined;
      if (peerId && claims) {
        claims.add(claim);
        this.peerDialClaims.set(peerId, claims);
      }
      let reused = false;
      try {
        return await log.observeConnectionDial(trigger, async () => {
          const connection = await node.dial(address, {
            ...this.dialOptions(signal),
            force,
            onProgress(event: { type: string }) {
              if (event.type === "dial-queue:add-to-dial-queue")
                claim.queued = true;
              if (event.type === "dial-queue:already-connected") reused = true;
              if (event.type === "dial-queue:already-in-dial-queue") {
                reused = true;
                for (const owner of claims ?? []) {
                  if (owner.node === node && owner.queued)
                    owner.joined.push(claim);
                }
              }
            },
          });
          try {
            await assertEligible();
            assertDialedPeer(connection, peerId);
            claim.accepted = connection;
            return connection;
          } catch (error) {
            const stillShared =
              signal?.aborted &&
              error === signal.reason &&
              this.started &&
              this.node === node &&
              claim.joined.some(
                (reader) =>
                  !reader.signal?.aborted &&
                  (!reader.settled || reader.accepted === connection)
              );
            if (
              !reused &&
              !stillShared &&
              !existingConnections.has(connection) &&
              connection.direction !== "inbound" &&
              !connection.streams?.length
            )
              await connection.close?.().catch(() => undefined);
            throw error;
          }
        });
      } finally {
        claim.settled = true;
        claims?.delete(claim);
        if (peerId && claims?.size === 0) this.peerDialClaims.delete(peerId);
      }
    };

    let dialedConnection: any;
    if (target.startsWith("/")) {
      if (!this.eligibleDialAddresses([target]).includes(target)) {
        log.observeNetworkWork(
          "Network work deferred",
          trigger,
          "no_eligible_address"
        );
        throw new Error("no_eligible_address");
      }
      dialedConnection = await dial(
        ensureLegacyMultiaddrApi(multiaddr(target)),
        existing?.hasRelay === true && targetPath === "direct"
      );
      this.observePeerConnection(dialedConnection, "dial result", dialContext);
      if (peerId)
        this.logPeerConnectionSnapshot(peerId, "dial completed", dialContext);
      return;
    }

    const peerIdObject = await peerIdObjectForTarget(target);
    const storedPeer = await node.peerStore
      ?.get?.(peerIdObject)
      .catch(() => undefined);
    const allStoredTargets = (storedPeer?.addresses ?? [])
      .map((address: any) => address?.multiaddr?.toString?.())
      .filter(
        (address: unknown): address is string => typeof address === "string"
      );
    const storedTargets = this.eligibleDialAddresses(
      peerDialTargets(target, allStoredTargets)
    ).sort((left: string, right: string) => {
      const leftPriority = connectionPathForAddr(left) === "relay" ? 0 : 1;
      const rightPriority = connectionPathForAddr(right) === "relay" ? 0 : 1;
      return leftPriority - rightPriority;
    });
    log.debug("Peer ID dial resolved stored targets", {
      peerId,
      storedTargets,
    });
    let lastError: unknown;
    for (const storedTarget of storedTargets) {
      try {
        dialedConnection = await dial(
          ensureLegacyMultiaddrApi(multiaddr(storedTarget)),
          true
        );
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!dialedConnection) {
      if (allStoredTargets.length > 0 && storedTargets.length === 0) {
        log.observeNetworkWork(
          "Network work deferred",
          trigger,
          "no_eligible_address"
        );
        throw new Error("no_eligible_address");
      }
      if (storedTargets.length > 0 && lastError) throw lastError;
      dialedConnection = await dial(peerIdObject);
    }
    this.observePeerConnection(dialedConnection, "dial result", dialContext);
    if (peerId)
      this.logPeerConnectionSnapshot(peerId, "dial completed", dialContext);
  }

  async disconnect(peerId: string): Promise<void> {
    if (!this.node || !this.started) return;
    await this.node.hangUp?.(await peerIdObjectForTarget(peerId));
  }

  onMessage(protocol: string, cb: MessageHandler): void {
    if (this.streamHandlersByProtocol.has(protocol))
      throw new Error("protocol_stream_handler_already_registered");
    const list = this.handlersByProtocol.get(protocol) || [];
    list.push(cb);
    this.handlersByProtocol.set(protocol, list);
    if (list.length === 1) {
      log.debug("Registered protocol handler", { protocol });
    }
  }

  onStream(protocol: string, cb: MessageStreamHandler): void {
    if (
      this.streamHandlersByProtocol.has(protocol) ||
      (this.handlersByProtocol.get(protocol)?.length ?? 0) > 0
    ) {
      throw new Error("protocol_handler_already_registered");
    }
    this.streamHandlersByProtocol.set(protocol, cb);
    log.debug("Registered protocol stream handler", { protocol });
  }

  onPeerConnected(cb: (peerId: string) => void): void {
    this.connectBus.on(cb);
  }

  onPeerDisconnected(cb: (peerId: string) => void): void {
    this.disconnectBus.on(cb);
  }

  subscribePeerReachability(cb: (peerId: string) => void): () => void {
    const unsubscribeConnect = this.connectBus.on(cb);
    const unsubscribeDisconnect = this.disconnectBus.on(cb);
    return () => {
      unsubscribeConnect();
      unsubscribeDisconnect();
    };
  }

  subscribePeerDiscovery(
    cb: (peerId: string, targets: string[]) => void
  ): () => void {
    return this.peerDiscoveryBus.on(({ peerId, targets }) =>
      cb(peerId, targets)
    );
  }

  subscribeRelayReachability(cb: (peerIds: string[]) => void): () => void {
    const publish = (addrs: string[]) => {
      cb(
        dedupeStrings(
          addrs.flatMap((addr) => {
            const id = addr.match(/\/p2p\/([^/]+)\/p2p-circuit(?:\/|$)/)?.[1];
            return id ? [id] : [];
          })
        )
      );
    };
    publish(this.selfMultiaddrs());
    return this.selfPeerUpdateBus.on(publish);
  }

  onRelayConnectionChanged(cb: () => void): void {
    this.relayConnectionBus.on(cb);
  }

  onSelfPeerUpdate(cb: (multiaddrs: string[]) => void): void {
    this.selfPeerUpdateBus.on(cb);
  }

  getConnectedPeers(): string[] {
    if (!this.node || !this.started) return [];
    const connections = this.describeActivePeerConnections();
    if (!connections) return Array.from(this.connectedPeerIds);
    return dedupeStrings(
      connections.flatMap(({ peerId }) => (peerId ? [peerId] : []))
    );
  }

  getSelfMultiaddrs(): string[] {
    if (!this.node || !this.started) {
      return [];
    }
    return this.selfMultiaddrs();
  }

  getPeerConnectionInfo(): PeerConnectionInfo[] {
    if (!this.node || !this.started) return [];
    const byPeer = new Map<string, PeerConnectionDescription[]>();
    const activeConnections = this.describeActivePeerConnections();
    if (activeConnections) {
      for (const connection of activeConnections) {
        if (!connection.peerId) continue;
        const connections = byPeer.get(connection.peerId) ?? [];
        connections.push(connection);
        byPeer.set(connection.peerId, connections);
      }
    } else {
      for (const peerId of this.connectedPeerIds)
        byPeer.set(peerId, this.observedPeerConnections(peerId));
    }
    return Array.from(byPeer.entries()).map(([peerId, connections]) =>
      summarizePeerConnectionInfo(peerId, connections)
    );
  }

  getRelayConnectionInfo(): RelayConnectionInfo[] {
    const relays = this.opts.relayAddresses || [];
    if (!relays.length) return [];

    if (
      !this.node ||
      !this.started ||
      typeof this.node.getConnections !== "function"
    ) {
      return relays.map((address) =>
        summarizeRelayConnectionInfo(address, [], true)
      );
    }

    let connections: PeerConnectionDescription[] = [];
    try {
      connections = (this.node.getConnections() || [])
        .filter((conn: any) => this.isRelayConnection(conn))
        .map((conn: any) => describeConnection(conn));
    } catch {
      connections = [];
    }

    return relays.map((address) =>
      summarizeRelayConnectionInfo(address, connections, false)
    );
  }

  async getSignedPeerRecord(): Promise<Uint8Array> {
    if (!this.node || !this.started) throw new Error("messaging_not_started");
    const currentMultiaddrsKey = this.selfMultiaddrs().sort().join("\n");
    const existing = await this.node.peerStore?.get?.(this.node.peerId);
    if (
      this.cachedSignedPeerRecord &&
      this.cachedSignedPeerRecordMultiaddrsKey === currentMultiaddrsKey
    ) {
      let superseded = false;
      if (
        existing?.peerRecordEnvelope instanceof Uint8Array &&
        !sameRecordBytes(
          existing.peerRecordEnvelope,
          this.cachedSignedPeerRecord
        )
      ) {
        const { PeerRecord, RecordEnvelope } =
          await import("@libp2p/peer-record");
        try {
          const sequence = (bytes: Uint8Array) =>
            PeerRecord.createFromProtobuf(
              RecordEnvelope.createFromProtobuf(bytes).payload
            ).seqNumber;
          superseded =
            sequence(existing.peerRecordEnvelope) >=
            sequence(this.cachedSignedPeerRecord);
        } catch {
          superseded = true;
        }
      }
      if (!superseded) return Uint8Array.from(this.cachedSignedPeerRecord);
      // Identify signs records independently. Even unchanged addresses need a
      // fresh sequence when its record has overtaken our cached Pairing Target.
      this.cachedSignedPeerRecord = null;
      this.selfPeerRecordDirty = true;
    }
    if (this.cachedSignedPeerRecordMultiaddrsKey !== currentMultiaddrsKey) {
      this.cachedSignedPeerRecord = null;
      this.selfPeerRecordDirty = true;
    }
    if (
      !this.selfPeerRecordDirty &&
      existing?.peerRecordEnvelope instanceof Uint8Array
    ) {
      this.cachedSignedPeerRecord = Uint8Array.from(
        existing.peerRecordEnvelope
      );
      this.cachedSignedPeerRecordMultiaddrsKey = currentMultiaddrsKey;
      await this.persistPeerRecord(
        safePeerId(this.node.peerId),
        this.cachedSignedPeerRecord
      );
      return Uint8Array.from(this.cachedSignedPeerRecord);
    }
    const privateKey = this.opts.privateKey ?? this.node.privateKey;
    if (!privateKey) {
      if (existing?.peerRecordEnvelope instanceof Uint8Array) {
        return Uint8Array.from(existing.peerRecordEnvelope);
      }
      throw new Error("private_key_unavailable");
    }
    const { PeerRecord, RecordEnvelope } = await import("@libp2p/peer-record");
    let seqNumber = BigInt(Date.now());
    if (existing?.peerRecordEnvelope instanceof Uint8Array) {
      try {
        const previousEnvelope = RecordEnvelope.createFromProtobuf(
          existing.peerRecordEnvelope
        );
        const previousRecord = PeerRecord.createFromProtobuf(
          previousEnvelope.payload
        );
        if (seqNumber <= previousRecord.seqNumber)
          seqNumber = previousRecord.seqNumber + 1n;
      } catch {
        // Invalid existing self records are replaced using the current clock.
      }
    }
    const envelope = await RecordEnvelope.seal(
      new PeerRecord({
        peerId: this.node.peerId,
        multiaddrs: this.node.getMultiaddrs(),
        seqNumber,
      }),
      privateKey
    );
    this.cachedSignedPeerRecord = Uint8Array.from(envelope.marshal());
    this.cachedSignedPeerRecordMultiaddrsKey = currentMultiaddrsKey;
    this.selfPeerRecordDirty = false;
    await this.persistPeerRecord(
      safePeerId(this.node.peerId),
      this.cachedSignedPeerRecord
    );
    return Uint8Array.from(this.cachedSignedPeerRecord);
  }

  async getSignedPeerRecordFor(
    peerId: string
  ): Promise<Uint8Array | undefined> {
    if (!this.node || !this.started) throw new Error("messaging_not_started");
    if (peerId === safePeerId(this.node.peerId))
      return this.getSignedPeerRecord();
    const record = await this.node.peerStore?.get?.(
      await peerIdObjectForTarget(peerId)
    );
    if (record?.peerRecordEnvelope instanceof Uint8Array) {
      const envelope = Uint8Array.from(record.peerRecordEnvelope);
      await this.persistPeerRecord(peerId, envelope);
      return envelope;
    }
    const persisted = this.persistedPeerRecords.get(peerId);
    return persisted ? Uint8Array.from(persisted) : undefined;
  }

  async importSignedPeerRecord(
    expectedPeerId: string,
    record: Uint8Array
  ): Promise<void> {
    if (!this.node || !this.started) throw new Error("messaging_not_started");
    if (
      this.forgottenPeerIds.has(expectedPeerId) ||
      (await this.opts.isPeerRevoked?.(expectedPeerId))
    ) {
      throw new Error("revoked_peer");
    }
    const peerId = await peerIdObjectForTarget(expectedPeerId);
    const imported = await consumeOrMatchSignedPeerRecord(
      this.node.peerStore,
      peerId,
      record
    );
    let retainedRecord = record;
    if (imported !== true) {
      const existing = await this.node.peerStore
        ?.get?.(peerId)
        .catch(() => undefined);
      const newer =
        existing?.peerRecordEnvelope instanceof Uint8Array
          ? await newerVerifiedSignedPeerRecord(
              existing.peerRecordEnvelope,
              record,
              expectedPeerId
            ).catch(() => undefined)
          : undefined;
      if (!newer) throw new Error("invalid_signed_peer_record");
      retainedRecord = newer;
    }
    if (
      this.forgottenPeerIds.has(expectedPeerId) ||
      (await this.opts.isPeerRevoked?.(expectedPeerId))
    ) {
      await this.forgetPeer(expectedPeerId).catch(() => undefined);
      throw new Error("revoked_peer");
    }
    await this.persistPeerRecord(expectedPeerId, retainedRecord);
  }

  async forgetPeer(peerId: string): Promise<void> {
    this.forgottenPeerIds.add(peerId);
    this.persistedPeerRecords.delete(peerId);
    const write = async () => {
      await this.opts.signedPeerRecordPersistence?.remove(peerId);
    };
    this.peerRecordWrite = this.peerRecordWrite.then(write, write);
    const persistenceResult = await this.peerRecordWrite.then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    );
    let peerStoreResult: { ok: true } | { ok: false; error: unknown } = {
      ok: true,
    };
    if (this.node && this.started) {
      try {
        const peerIdObject = await peerIdObjectForTarget(peerId);
        await this.node.peerStore?.delete?.(peerIdObject);
      } catch (error) {
        peerStoreResult = { ok: false, error };
      }
    }
    if (!persistenceResult.ok) throw persistenceResult.error;
    if (!peerStoreResult.ok) throw peerStoreResult.error;
  }

  private async restorePeerRecords(): Promise<void> {
    const stored = this.opts.signedPeerRecordPersistence
      ? await this.opts.signedPeerRecordPersistence.load().catch(() => ({}))
      : {};
    const selfPeerId = safePeerId(this.node?.peerId);
    for (const [peerId, storedRecord] of Object.entries(stored)) {
      // Self records describe runtime reachability and must be regenerated from
      // the current listeners instead of restoring addresses from a prior run.
      if (peerId === selfPeerId) continue;
      if (await this.opts.isPeerRevoked?.(peerId)) {
        this.forgottenPeerIds.add(peerId);
        const peerIdObject = await peerIdObjectForTarget(peerId).catch(
          () => undefined
        );
        await Promise.allSettled([
          this.opts.signedPeerRecordPersistence?.remove(peerId) ??
            Promise.resolve(),
          peerIdObject
            ? (this.node?.peerStore?.delete?.(peerIdObject) ??
              Promise.resolve())
            : Promise.resolve(),
        ]);
        continue;
      }
      if (!(storedRecord instanceof Uint8Array) || storedRecord.length === 0)
        continue;
      const record = Uint8Array.from(storedRecord);
      try {
        const expectedPeerId = await peerIdObjectForTarget(peerId);
        if (
          await consumeOrMatchSignedPeerRecord(
            this.node?.peerStore,
            expectedPeerId,
            record
          )
        ) {
          this.persistedPeerRecords.set(peerId, record);
        }
      } catch {
        // A stale or invalid record is deliberately not restored.
      }
    }
  }

  private async persistPeerRecord(
    peerId: string | null,
    record: Uint8Array
  ): Promise<void> {
    if (!peerId) return;
    this.persistedPeerRecords.set(peerId, Uint8Array.from(record));
    if (!this.opts.signedPeerRecordPersistence) return;
    const write = async () => {
      await this.opts.signedPeerRecordPersistence
        ?.save(peerId, record)
        .catch(() => undefined);
    };
    this.peerRecordWrite = this.peerRecordWrite.then(write, write);
    await this.peerRecordWrite;
  }

  async refreshPeerRecord(peerId: string, signal?: AbortSignal): Promise<void> {
    if (!this.node || !this.started) throw new Error("messaging_not_started");
    if (signal && this.opts.isPeerKnown) {
      if (!(await this.opts.isPeerKnown(peerId)))
        throw new Error("peer_not_active");
    } else if (await this.opts.isPeerRevoked?.(peerId)) {
      throw new Error("revoked_peer");
    }
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(
      this.opts.rendezvousTimeoutMs ?? this.opts.dialTimeoutMs ?? 12_000
    );
    const managedRecord = await this.managedHost?.lookupPeer(
      peerId,
      combineNetworkSignals(signal, timeout) ?? timeout
    );
    signal?.throwIfAborted();
    if (managedRecord) {
      await this.importSignedPeerRecord(peerId, managedRecord);
      return;
    }
    await this.relayLifecycle.lookupPeer(
      peerId,
      async (peer, record) => {
        signal?.throwIfAborted();
        try {
          await this.importSignedPeerRecord(peer, record);
          return true;
        } catch {
          log.debug(
            "Rendezvous lookup returned an invalid Signed Peer Record",
            {
              peerId,
            }
          );
          return false;
        }
      },
      signal
    );
  }

  private async openStream(protocol: string, target: string): Promise<any> {
    if (!this.node) {
      throw new Error("messaging_not_started");
    }
    const options = this.openStreamOptions();
    if (target.startsWith("/")) {
      if (!this.eligibleDialAddresses([target]).includes(target))
        throw new Error("no_eligible_address");
      return await this.node.dialProtocol(
        ensureLegacyMultiaddrApi(multiaddr(target)),
        protocol,
        options
      );
    }

    const existing = this.findConnectionByPeerId(target);
    if (existing?.newStream) {
      return await existing.newStream(protocol, options);
    }

    throw new Error("peer_not_connected");
  }

  private async handleDiscoveredPeer(peer: any): Promise<void> {
    const peerId = safePeerId(peer?.id ?? peer?.peerId ?? peer);
    if (!peerId || this.discoveryDialing.has(peerId)) {
      return;
    }
    // Discovery is reachability only.  It may dial an already Active Member,
    // never an ambient peer; Pairing uses refreshPeerRecord() above as its narrow
    // pre-Admission exception.
    if (!(await this.opts.isPeerKnown?.(peerId))) return;
    const existing = this.peerConnectionSummary(peerId);
    if (existing?.hasDirect) return;

    const allTargets = this.eligibleDialAddresses(
      discoveredPeerTargets(peer, peerId)
    );
    const targets = existing?.hasRelay
      ? allTargets.filter(isDirectConnectionTarget)
      : allTargets;
    if (targets.length === 0) {
      log.debug("Discovered peer has no dialable addresses", {
        peerId,
        relayOnly: existing?.hasRelay === true,
        discoveredTargets: allTargets,
      });
      return;
    }

    if (this.opts.schedulePeerDiscovery) {
      const routes = targets.filter((target) => target.startsWith("/"));
      if (routes.length)
        this.peerDiscoveryBus.emit({ peerId, targets: routes });
      return;
    }

    this.discoveryDialing.add(peerId);
    log.debug("Discovered peer", { peerId, targets });
    try {
      for (const target of targets) {
        try {
          await this.connect(target, undefined, "discovery");
          return;
        } catch (err: any) {
          log.debug("Discovered peer dial failed", {
            peerId,
            target,
            error: err?.message || err,
          });
        }
      }
    } finally {
      this.discoveryDialing.delete(peerId);
    }
  }

  private openStreamOptions(): {
    runOnLimitedConnection: true;
    signal?: AbortSignal;
  } {
    return this.dialOptions();
  }

  private dialOptions(signal?: AbortSignal): {
    runOnLimitedConnection: true;
    signal?: AbortSignal;
  } {
    return networkDialOptions(signal, this.opts.dialTimeoutMs);
  }

  private async targetPeerId(target: string): Promise<string | null> {
    if (target.startsWith("/")) {
      try {
        return getPeerIdFromMultiaddr(multiaddr(target)) || null;
      } catch {
        return null;
      }
    }
    try {
      return (await peerIdObjectForTarget(target)).toString();
    } catch {
      return target;
    }
  }

  private findConnectionByPeerId(peerId: string): any | null {
    try {
      const conns = this.node?.getConnections?.() || [];
      return (
        conns
          .filter(isOpenConnection)
          .sort(
            (left: any, right: any) =>
              Number(describeConnection(right).path === "direct") -
              Number(describeConnection(left).path === "direct")
          )
          .find(
            (c: any) =>
              safePeerId(c?.remotePeer) === peerId &&
              this.eligibleDialAddresses([c?.remoteAddr?.toString?.() ?? ""])
                .length > 0
          ) || null
      );
    } catch {
      return null;
    }
  }

  private markPeerConnected(peerId: string, forceEmit = false): void {
    if (!peerId || this.relayPeerIds.has(peerId)) return;
    const wasConnected = this.connectedPeerIds.has(peerId);
    this.connectedPeerIds.add(peerId);
    if (!wasConnected || forceEmit) {
      this.connectBus.emit(peerId);
    }
  }

  private markPeerDisconnected(peerId: string): void {
    if (!peerId || this.relayPeerIds.has(peerId)) return;
    this.connectedPeerIds.delete(peerId);
    this.observedConnectionPaths.delete(peerId);
    this.relayUpgradeLoggedPeerIds.delete(peerId);
    this.disconnectBus.emit(peerId);
  }

  private observePeerConnection(
    conn: any,
    source: string,
    context?: Record<string, unknown>
  ): void {
    const detail = describeConnection(conn);
    if (!detail.peerId || this.relayPeerIds.has(detail.peerId)) return;
    const previous =
      this.observedConnectionPaths.get(detail.peerId) ??
      new Set<PeerConnectionPath>();
    const hadRelay = previous.has("relay");
    const hadDirect = previous.has("direct");
    if (detail.path !== "unknown") {
      previous.add(detail.path);
      this.observedConnectionPaths.set(detail.peerId, previous);
    }

    log.debug("Peer connection observed", {
      ...context,
      ...detail,
      source,
      observedPaths: Array.from(previous),
      afterRelayDial: this.relayDialPeerIds.has(detail.peerId),
    });

    if (
      detail.path === "direct" &&
      hadRelay &&
      !hadDirect &&
      !this.relayUpgradeLoggedPeerIds.has(detail.peerId)
    ) {
      this.relayUpgradeLoggedPeerIds.add(detail.peerId);
      log.info("Peer connection upgraded from relay to direct", {
        peerId: detail.peerId,
        directAddr: detail.addr,
        source,
        afterRelayDial: this.relayDialPeerIds.has(detail.peerId),
      });
    }
    this.markPeerConnected(detail.peerId, true);
    if (detail.path === "direct") this.releaseRelayedConnections(detail.peerId);
  }

  private releaseRelayedConnections(peerId: string): void {
    if (!this.started || this.relayReleaseTimers.has(peerId)) return;
    const connections = (this.node?.getConnections?.() ?? []).filter(
      (connection: any) =>
        isOpenConnection(connection) &&
        safePeerId(connection.remotePeer) === peerId
    );
    if (
      !connections.some(
        (connection: any) => describeConnection(connection).path === "direct"
      )
    )
      return;
    const relayed = connections.filter(
      (connection: any) => describeConnection(connection).path === "relay"
    );
    let busy = false;
    for (const connection of relayed) {
      // Let in-flight one-way protocol frames finish before releasing relay
      // capacity. WebRTC signalling addresses still carry direct data traffic.
      if (
        connection.streams?.some((stream: any) => stream.status !== "closed")
      ) {
        busy = true;
        continue;
      }
      void connection
        .close?.({ signal: AbortSignal.timeout(5_000) })
        .catch((error: unknown) =>
          log.debug("Upgraded relay connection cleanup failed", {
            peerId,
            error,
          })
        );
    }
    if (busy) {
      this.relayReleaseTimers.set(
        peerId,
        setTimeout(() => {
          this.relayReleaseTimers.delete(peerId);
          this.releaseRelayedConnections(peerId);
        }, 1_000)
      );
    }
  }

  private logPeerConnectionClosed(conn: any): void {
    const detail = describeConnection(conn);
    if (!detail.peerId || this.relayPeerIds.has(detail.peerId)) return;
    const remainingConnections =
      this.describeActivePeerConnections(detail.peerId) ?? [];
    log.debug("Peer connection closed", {
      ...detail,
      remainingConnections,
    });
    if (remainingConnections.length === 0) {
      this.markPeerDisconnected(detail.peerId);
    } else {
      this.markPeerConnected(detail.peerId, true);
    }
  }

  private logPeerConnectionSnapshot(
    peerId: string,
    reason: string,
    context?: Record<string, unknown>
  ): void {
    const activeConnections = this.describeActivePeerConnections(peerId) ?? [];
    const activePaths = Array.from(
      new Set(activeConnections.map((c) => c.path))
    );
    const observed =
      this.observedConnectionPaths.get(peerId) ?? new Set<PeerConnectionPath>();
    activePaths.forEach((path) => {
      if (path !== "unknown") observed.add(path);
    });
    if (observed.size > 0) this.observedConnectionPaths.set(peerId, observed);
    const hasRelay = activePaths.includes("relay");
    const hasDirect = activePaths.includes("direct");
    const afterRelayDial = this.relayDialPeerIds.has(peerId);
    const payload = {
      peerId,
      reason,
      activePaths,
      hasRelay,
      hasDirect,
      afterRelayDial,
      activeConnections,
      ...context,
    };

    if (
      afterRelayDial &&
      hasDirect &&
      !this.relayUpgradeLoggedPeerIds.has(peerId)
    ) {
      this.relayUpgradeLoggedPeerIds.add(peerId);
      log.info("Peer has direct connection after relay dial", payload);
      return;
    }

    if (context?.viaRelay === true) {
      log.info("Peer relay dial connection status", payload);
      return;
    }

    log.debug("Peer connection snapshot", payload);
  }

  private describeActivePeerConnections(
    peerId?: string
  ): PeerConnectionDescription[] | undefined {
    try {
      const connections = this.node?.getConnections?.();
      if (!Array.isArray(connections)) return;
      return connections
        .filter(
          (connection: any) =>
            isOpenConnection(connection) &&
            !this.isRelayConnection(connection) &&
            (!peerId || safePeerId(connection?.remotePeer) === peerId)
        )
        .map(describeConnection);
    } catch {
      return undefined;
    }
  }

  private observedPeerConnections(peerId: string): PeerConnectionDescription[] {
    if (!this.connectedPeerIds.has(peerId)) return [];
    return Array.from(
      this.observedConnectionPaths.get(peerId) ?? [],
      (path) => ({
        peerId,
        addr: null,
        path,
      })
    );
  }

  private peerConnectionSummary(peerId: string): PeerConnectionInfo | null {
    const connections =
      this.describeActivePeerConnections(peerId) ??
      this.observedPeerConnections(peerId);
    return connections.length > 0
      ? summarizePeerConnectionInfo(peerId, connections)
      : null;
  }

  private handleIncoming(protocol: string) {
    return async (data: any, providedConnection?: any) => {
      const stream = data?.stream ?? data;
      const conn =
        providedConnection ?? data?.connection ?? (stream as any)?.connection;
      const from = safePeerId(
        (conn as any)?.remotePeer ??
          (stream as any)?.remotePeer ??
          (conn as any)?.remotePeerId
      );
      if (!from) {
        log.warn("Incoming stream missing peer id", {
          protocol,
          dataKeys: data ? Object.keys(data).sort() : undefined,
          stream: describeStream(stream),
        });
      }

      const handlers = this.handlersByProtocol.get(protocol) ?? [];
      const streamHandler = this.streamHandlersByProtocol.get(protocol);
      if (handlers.length === 0 && !streamHandler) {
        log.debug("No handlers for incoming protocol", { protocol, from });
        return;
      }

      const iterable = getStreamIterable(stream);
      if (!iterable) {
        if (protocol === PAIRING_PROTOCOL) {
          const connectionPath = describeConnection(conn).path;
          const path =
            connectionPath === "relay"
              ? "relayed"
              : connectionPath === "direct"
                ? "direct"
                : "unknown";
          this.reportPairingRejection({
            reason: "invalid_framing",
            authenticatedPeerId: from ?? undefined,
            frameSize: 0,
            messageType: "unknown",
            connectionPath: path,
          });
          await this.closeInvalidPairingConnection(from, conn);
        }
        log.warn("Incoming stream missing async iterator", {
          protocol,
          from,
          dataKeys: data ? Object.keys(data).sort() : undefined,
          stream: describeStream(stream),
        });
        return;
      }

      try {
        log.debug("Incoming protocol stream", { protocol, from });
        if (streamHandler) {
          if (
            !from ||
            (this.opts.isPeerKnown && !(await this.opts.isPeerKnown(from)))
          ) {
            await closeMessageStream(stream, {
              ignoreClosedDataChannel: true,
            }).catch(() => undefined);
            return;
          }
          const policy = this.applicationStreamPolicy(protocol);
          const byteChunks = async function* (): AsyncIterable<Uint8Array> {
            const iterator = iterable[Symbol.asyncIterator]();
            try {
              while (true) {
                const next = policy.enforceProgressTimeout
                  ? await nextBeforeDeadline(
                      iterator,
                      Date.now() + policy.idleTimeoutMs,
                      policy.timeoutError
                    )
                  : await iterator.next();
                if (next.done) return;
                const chunk = next.value;
                const bytes = toU8(chunk);
                if (!bytes) throw new Error("invalid_stream_chunk");
                yield bytes;
              }
            } finally {
              await iterator.return?.().catch(() => undefined);
            }
          };
          if (protocol === HISTORY_PROTOCOL)
            log.info("Clip transport stream", {
              deliveryPath: "history",
              deliveryOutcome: "receive-started",
            });
          await streamHandler(from, byteChunks());
          return;
        }
        if (protocol === PAIRING_PROTOCOL) {
          // Pairing is intentionally one authenticated, bounded frame per stream.
          const connectionPath = describeConnection(conn).path;
          const path =
            connectionPath === "relay"
              ? "relayed"
              : connectionPath === "direct"
                ? "direct"
                : "unknown";
          if (!from) {
            this.reportPairingRejection({
              reason: "authenticated_identity_mismatch",
              frameSize: 0,
              messageType: "unknown",
              connectionPath: path,
            });
            await this.closeInvalidPairingConnection(from, conn);
            return;
          }
          const chunks: Uint8Array[] = [];
          let size = 0;
          for await (const chunk of iterable) {
            const bytes = toU8(chunk);
            if (!bytes) {
              this.reportPairingRejection({
                reason: "invalid_framing",
                authenticatedPeerId: from,
                frameSize: size,
                messageType: "unknown",
                connectionPath: path,
              });
              await this.closeInvalidPairingConnection(from, conn);
              return;
            }
            size += bytes.length;
            if (size > PAIRING_MAX_FRAME_BYTES + 10) {
              this.reportPairingRejection({
                reason: "oversized_frame",
                authenticatedPeerId: from,
                frameSize: size,
                messageType: "unknown",
                connectionPath: path,
              });
              await this.closeInvalidPairingConnection(from, conn);
              return;
            }
            chunks.push(bytes);
          }
          const frame = concatBytes(chunks, size);
          const inspected = inspectPairingFrame(frame);
          if (!inspected.ok) {
            this.reportPairingRejection({
              reason: inspected.reason,
              authenticatedPeerId: from,
              frameSize: size,
              messageType: "unknown",
              connectionPath: path,
            });
            await this.closeInvalidPairingConnection(from, conn);
            return;
          }
          for (const handler of handlers) handler(from, frame);
          return;
        }
        if (protocol === MEMBERSHIP_PROTOCOL) {
          // Like Pairing, Membership Reconciliation is exactly one bounded
          // length-prefixed protobuf view per short-lived stream.
          if (!from) return;
          const chunks: Uint8Array[] = [];
          let size = 0;
          for await (const chunk of iterable) {
            const bytes = toU8(chunk);
            if (!bytes) return;
            size += bytes.length;
            if (size > MEMBERSHIP_MAX_FRAME_BYTES + 10) return;
            chunks.push(bytes);
          }
          const frame = concatBytes(chunks, size);
          if (!decodeMembershipFrame(frame)) return;
          for (const handler of handlers) handler(from, frame);
          return;
        }
        if (protocol === CLIP_PROTOCOL) {
          // Live Clip delivery is one bounded frame per stream.  A malformed
          // stream is isolated to this protocol stream; the authenticated
          // connection remains usable for Membership and Pairing.
          if (
            !from ||
            (this.opts.isPeerKnown && !(await this.opts.isPeerKnown(from)))
          ) {
            await closeMessageStream(stream, {
              ignoreClosedDataChannel: true,
            }).catch(() => undefined);
            return;
          }
          const maximumBytes =
            this.opts.liveClipMaxFrameBytes ?? LIVE_CLIP_MAX_FRAME_BYTES;
          const idleTimeoutMs =
            this.opts.liveClipStreamIdleTimeoutMs ??
            DEFAULT_APPLICATION_STREAM_IDLE_TIMEOUT_MS;
          const frame = await readBoundedLiveClipFrame(
            iterable,
            maximumBytes,
            idleTimeoutMs
          );
          if (!frame || !decodeLiveClipFrame(frame, maximumBytes)) {
            log.warn("Clip transport stream", {
              deliveryPath: "live",
              deliveryOutcome: "receive-failed",
            });
            await closeMessageStream(stream, {
              ignoreClosedDataChannel: true,
            }).catch(() => undefined);
            return;
          }
          log.info("Clip transport stream", {
            deliveryPath: "live",
            deliveryOutcome: "received",
          });
          for (const handler of handlers) handler(from, frame);
          return;
        }
        for await (const chunk of iterable) {
          const buf = toU8(chunk);
          if (!buf || buf.length === 0) {
            log.debug("Incoming chunk empty or not bytes", {
              protocol,
              from,
              type: typeof chunk,
              ctor: (chunk as any)?.constructor?.name,
            });
            continue;
          }
          if (!from) continue;
          for (const h of handlers) h(from, buf);
        }
      } catch (err: any) {
        if (protocol === CLIP_PROTOCOL || protocol === HISTORY_PROTOCOL)
          log.warn("Clip transport stream", {
            deliveryPath: protocol === CLIP_PROTOCOL ? "live" : "history",
            deliveryOutcome: "receive-failed",
          });
        if (protocol === PAIRING_PROTOCOL) {
          const connectionPath = describeConnection(conn).path;
          const path =
            connectionPath === "relay"
              ? "relayed"
              : connectionPath === "direct"
                ? "direct"
                : "unknown";
          this.reportPairingRejection({
            reason: "invalid_framing",
            authenticatedPeerId: from ?? undefined,
            frameSize: 0,
            messageType: "unknown",
            connectionPath: path,
          });
          await this.closeInvalidPairingConnection(from, conn);
        }
        if (streamHandler) {
          abortMessageStream(stream, err);
          await closeMessageStream(stream, {
            ignoreClosedDataChannel: true,
          }).catch(() => undefined);
        }
        log.debug("Incoming stream failed", {
          protocol,
          from,
          failure: err instanceof Error ? err : new Error(String(err)),
        });
      } finally {
        await closeMessageStream(stream, {
          ignoreClosedDataChannel: true,
        }).catch(() => undefined);
      }
    };
  }

  private async closeInvalidPairingConnection(
    peerId: string | null,
    conn: any
  ): Promise<void> {
    try {
      if (
        peerId &&
        (await (this.opts.isPeerKnown?.(peerId) ?? Promise.resolve(false)))
      )
        return;
      if (peerId) await this.disconnect(peerId);
      else await conn?.close?.();
    } catch {
      // The invalid stream is already closed; connection cleanup is best-effort.
    }
  }

  private handleSelfReachabilityChanged(): void {
    if (!this.started) return;
    this.cachedSignedPeerRecord = null;
    this.selfPeerRecordDirty = true;
    this.emitSelfPeerUpdate();
    this.relayLifecycle.reachabilityUpdated();
  }

  private emitSelfPeerUpdate(): void {
    try {
      const unique = this.selfMultiaddrs();
      const key = [...unique].sort().join("\n");
      if (key === this.lastSelfMultiaddrsKey) return;
      this.lastSelfMultiaddrsKey = key;
      this.managedHost?.reachabilityUpdated(unique);
      this.selfPeerUpdateBus.emit(unique);
    } catch {
      // ignore
    }
  }

  private selfMultiaddrs(): string[] {
    const addrs = this.node?.getMultiaddrs?.() ?? [];
    const list = Array.isArray(addrs)
      ? addrs.map((a: any) =>
          typeof a?.toString === "function" ? a.toString() : String(a)
        )
      : [];
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const a of list) {
      if (typeof a !== "string" || a.length === 0) continue;
      if (seen.has(a)) continue;
      seen.add(a);
      unique.push(a);
    }
    return unique;
  }

  private isRelayConnection(conn: any): boolean {
    const pid = safePeerId(conn?.remotePeer);
    const addrStr = conn?.remoteAddr?.toString?.();
    if (pid) return this.relayPeerIds.has(pid);
    if (addrStr) {
      if (this.relayAddrSet.has(addrStr)) return true;
      try {
        const addrPeerId = getPeerIdFromMultiaddr(multiaddr(addrStr));
        if (addrPeerId && this.relayPeerIds.has(addrPeerId)) return true;
      } catch {
        // ignore unparsable connection addr
      }
    }
    return false;
  }
}

export function createLibp2pMessagingTransport(
  options?: Libp2pMessagingOptions
): StreamingMessagingTransport &
  Pick<
    Libp2pMessagingTransport,
    "managedRelayHost" | "setEligibleDialAddresses" | "setRelayActivity"
  > {
  return new Libp2pMessagingTransport(options);
}

function safePeerId(peer: any): string | null {
  if (!peer) return null;
  try {
    if (typeof peer === "string") return peer;
    if (typeof peer.toString === "function") return peer.toString();
  } catch {
    // ignore
  }
  return null;
}

function assertDialedPeer(
  connection: any,
  expectedPeerId: string | null
): void {
  if (expectedPeerId && safePeerId(connection?.remotePeer) !== expectedPeerId) {
    throw new Error("peer_identity_mismatch");
  }
  if (!isOpenConnection(connection)) {
    throw new Error("peer_not_connected");
  }
}

function buildRelayPeerIdSet(relays: string[]) {
  const set = new Set<string>();
  for (const addr of relays || []) {
    const pid = relayPeerIdForAddress(addr);
    if (pid) set.add(pid);
  }
  return set;
}

function relayPeerIdForAddress(addr: string): string | null {
  try {
    return getPeerIdFromMultiaddr(multiaddr(addr)) ?? null;
  } catch {
    return null;
  }
}

async function peerIdObjectForTarget(target: string): Promise<any> {
  const { deviceIdToPeerIdObject } = await import("./peerId.js");
  return await deviceIdToPeerIdObject(target);
}

function discoveredPeerTargets(peer: any, peerId: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (target: any) => {
    const value =
      typeof target?.toString === "function"
        ? target.toString()
        : String(target || "");
    if (!value || seen.has(value)) return;
    seen.add(value);
    out.push(value);
  };
  const addrs = Array.isArray(peer?.multiaddrs)
    ? peer.multiaddrs
    : Array.isArray(peer?.addrs)
      ? peer.addrs
      : [];
  addrs.forEach(add);
  add(peerId);
  return out;
}

function describeConnection(conn: any): PeerConnectionDescription {
  const peerId = safePeerId(
    conn?.remotePeer ?? conn?.remotePeerId ?? conn?.peer
  );
  const addr =
    typeof conn?.remoteAddr?.toString === "function"
      ? conn.remoteAddr.toString()
      : null;
  return {
    peerId,
    addr,
    path: connectionPathForConnection(conn, addr),
    direction: conn?.stat?.direction,
    status: typeof conn?.status === "string" ? conn.status : undefined,
    streams: Array.isArray(conn?.streams) ? conn.streams.length : undefined,
  };
}

function summarizePeerConnectionInfo(
  peerId: string,
  connections: PeerConnectionDescription[]
): PeerConnectionInfo {
  const hasDirect = connections.some((conn) => conn.path === "direct");
  const hasRelay = connections.some((conn) => conn.path === "relay");
  const addrs = dedupeStrings(
    connections
      .map((conn) => conn.addr)
      .filter(
        (addr): addr is string => typeof addr === "string" && addr.length > 0
      )
  );
  return {
    peerId,
    path: hasDirect ? "direct" : hasRelay ? "relay" : "unknown",
    hasDirect,
    hasRelay,
    addrs,
  };
}

function summarizeRelayConnectionInfo(
  address: string,
  connections: PeerConnectionDescription[],
  transportUnavailable: boolean
): RelayConnectionInfo {
  const peerId = relayPeerIdForAddress(address);
  const matching = connections.filter((conn) => {
    if (peerId && conn.peerId === peerId) return true;
    return conn.addr === address;
  });
  const addrs = dedupeStrings(
    matching
      .map((conn) => conn.addr)
      .filter(
        (addr): addr is string => typeof addr === "string" && addr.length > 0
      )
  );

  return {
    address,
    peerId,
    status:
      matching.length > 0
        ? "connected"
        : transportUnavailable || !peerId
          ? "unknown"
          : "disconnected",
    addrs,
  };
}

function isOpenConnection(connection: any): boolean {
  return connection?.status === undefined || connection.status === "open";
}

function sameRecordBytes(left: Uint8Array, right: Uint8Array): boolean {
  return (
    left.length === right.length &&
    left.every((byte, index) => byte === right[index])
  );
}

function connectionPathForAddr(addr: unknown): PeerConnectionPath {
  const value =
    typeof (addr as any)?.toString === "function"
      ? (addr as any).toString()
      : String(addr || "");
  return peerAddressPath(value);
}

function connectionPathForConnection(
  conn: any,
  addr: unknown
): PeerConnectionPath {
  if (conn?.limits != null) return "relay";
  return connectionPathForAddr(addr);
}

function isDirectConnectionTarget(target: string): boolean {
  return connectionPathForAddr(target) === "direct";
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function getStreamIterable(stream: any): AsyncIterable<any> | undefined {
  if (!stream) return undefined;
  if (typeof (stream as any)[Symbol.asyncIterator] === "function") {
    return stream as any;
  }
  const source = (stream as any)?.source;
  if (source && typeof source[Symbol.asyncIterator] === "function") {
    return source;
  }
  const inner = (stream as any)?.stream;
  if (inner && typeof inner[Symbol.asyncIterator] === "function") {
    return inner;
  }
  return undefined;
}

/** Reads exactly one bounded LiveClip stream and releases stalled streams. */
async function readBoundedLiveClipFrame(
  iterable: AsyncIterable<any>,
  maximumBytes: number,
  idleTimeoutMs: number
): Promise<Uint8Array | null> {
  const iterator = iterable[Symbol.asyncIterator]();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let expectedSize: number | null = null;
  const prefixBytes: number[] = [];
  let deadline = Date.now() + idleTimeoutMs;
  try {
    while (size <= (expectedSize ?? maximumBytes + 10)) {
      const next = await nextBeforeDeadline(iterator, deadline);
      if (next.done) {
        return expectedSize !== null && size === expectedSize
          ? concatBytes(chunks, size)
          : null;
      }
      const bytes = toU8(next.value);
      if (!bytes) return null;
      if (expectedSize !== null && size === expectedSize && bytes.length > 0)
        return null;

      if (expectedSize === null) {
        for (const byte of bytes) {
          prefixBytes.push(byte);
          if (prefixBytes.length > 10) return null;
          if ((byte & 0x80) === 0) {
            const payloadLength = decodeCanonicalLengthPrefix(prefixBytes);
            if (payloadLength === null || payloadLength > maximumBytes)
              return null;
            expectedSize = prefixBytes.length + payloadLength;
            break;
          }
        }
      }

      size += bytes.length;
      if (expectedSize !== null && size > expectedSize) return null;
      chunks.push(bytes);
      if (expectedSize !== null && size === expectedSize) {
        // A complete frame is the only progress event for this one-frame
        // protocol. Give the sender one fresh idle period to close the stream.
        deadline = Date.now() + idleTimeoutMs;
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    await iterator.return?.().catch(() => undefined);
  }
}

function decodeCanonicalLengthPrefix(bytes: number[]): number | null {
  let value = 0n;
  for (let index = 0; index < bytes.length; index += 1) {
    value |= BigInt(bytes[index] & 0x7f) << BigInt(index * 7);
  }
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  let canonicalLength = 1;
  for (let remaining = value; remaining >= 0x80n; remaining >>= 7n)
    canonicalLength += 1;
  return canonicalLength === bytes.length ? Number(value) : null;
}

async function nextBeforeDeadline<T>(
  iterator: AsyncIterator<T>,
  deadline: number,
  timeoutError = applicationStreamTimeoutError(CLIP_PROTOCOL)
): Promise<IteratorResult<T>> {
  const remainingMs = Math.max(0, deadline - Date.now());
  return await promiseWithTimeout(
    iterator.next(),
    remainingMs,
    timeoutError,
    () => undefined
  );
}

async function openApplicationStreamWithTimeout(
  opening: Promise<any>,
  timeoutMs: number,
  timeoutError: Error,
  signal?: AbortSignal
): Promise<any> {
  let lateFailure: Error | null = null;
  const guardedOpening = opening.then((stream) => {
    if (lateFailure) abortMessageStream(stream, lateFailure);
    return stream;
  });
  try {
    return await promiseWithTimeout(
      guardedOpening,
      timeoutMs,
      timeoutError,
      () => {
        lateFailure = timeoutError;
      },
      signal,
      (error) => {
        lateFailure = error;
      }
    );
  } catch (error) {
    lateFailure = error instanceof Error ? error : new Error(String(error));
    throw error;
  }
}

async function applicationStreamOperationWithTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  stream: any,
  timeoutError: Error,
  signal?: AbortSignal
): Promise<T> {
  return await promiseWithTimeout(
    operation,
    timeoutMs,
    timeoutError,
    () => abortMessageStream(stream, timeoutError),
    signal,
    (error) => abortMessageStream(stream, error)
  );
}

async function promiseWithTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  timeoutError: Error,
  onTimeout: () => void,
  signal?: AbortSignal,
  onAbort: (error: Error) => void = () => undefined
): Promise<T> {
  if (signal?.aborted) {
    const error = streamCancelledError();
    onAbort(error);
    throw error;
  }
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abortListener: (() => void) | undefined;
  const operations: Array<Promise<T>> = [operation];
  operations.push(
    new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        onTimeout();
        reject(timeoutError);
      }, timeoutMs);
    })
  );
  if (signal) {
    operations.push(
      new Promise<never>((_resolve, reject) => {
        abortListener = () => {
          const error = streamCancelledError();
          onAbort(error);
          reject(error);
        };
        signal.addEventListener("abort", abortListener, { once: true });
      })
    );
  }
  try {
    return await Promise.race(operations);
  } finally {
    if (timeout) clearTimeout(timeout);
    if (signal && abortListener)
      signal.removeEventListener("abort", abortListener);
  }
}

function abortMessageStream(stream: any, error: Error): void {
  try {
    stream?.abort?.(error);
  } catch {
    /* the affected stream is already closed */
  }
}

function applicationStreamTimeoutError(protocol: string): Error {
  return new Error(
    isHistoryProtocol(protocol)
      ? "history_stream_timeout"
      : "live_clip_stream_timeout"
  );
}

function streamCancelledError(): Error {
  return new Error("stream_cancelled");
}

function describeStream(stream: any) {
  if (!stream) return { missing: true };
  const keys = Object.keys(stream || {});
  const inner = (stream as any)?.stream;
  return {
    ctor: stream?.constructor?.name,
    keys,
    hasSink: typeof stream.sink === "function",
    hasWrite: typeof stream.write === "function",
    hasSend: typeof stream.send === "function",
    hasSource: Boolean((stream as any)?.source),
    hasIterable: typeof (stream as any)[Symbol.asyncIterator] === "function",
    inner: inner
      ? {
          ctor: inner?.constructor?.name,
          keys: Object.keys(inner || {}),
          hasSink: typeof inner.sink === "function",
          hasWrite: typeof inner.write === "function",
          hasSend: typeof inner.send === "function",
          hasSource: Boolean((inner as any)?.source),
          hasIterable:
            typeof (inner as any)[Symbol.asyncIterator] === "function",
        }
      : undefined,
  };
}
