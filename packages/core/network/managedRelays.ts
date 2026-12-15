import * as log from "../logger.js";
import { canAttemptNetwork, type NetworkActivity } from "./networkActivity.js";
import { RelayAccessError } from "./managedRelayTokens.js";
import type {
  RelayIncidentContext,
  RelayIncidentEvent,
} from "./relaySignInIncidents.js";
import { multiaddr } from "@multiformats/multiaddr";

export type RelayConfiguration =
  | { key: string; name: string; kind: "managed"; discoveryUrl: string }
  | {
      key: string;
      name: string;
      kind: "explicit";
      peerId: string;
      addresses: string[];
    };

export function canonicalDiscoveryUrl(value: string): string {
  if (typeof value !== "string" || !value)
    throw new Error("Invalid discovery URL");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid discovery URL");
  }
  if (
    url.protocol !== "https:" ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/v1/relay"
  ) {
    throw new Error(
      "Discovery URL must be the exact HTTPS /v1/relay endpoint without credentials, query or fragment"
    );
  }
  return url.href;
}

function isCompleteRelayAddress(
  address: string,
  expectedPeerId: string
): boolean {
  if (
    !address.endsWith(`/p2p/${expectedPeerId}`) ||
    address.includes("/p2p-circuit")
  )
    return false;
  const prefix = address.slice(0, -`/p2p/${expectedPeerId}`.length);
  const match = prefix.match(
    /^\/(?:ip4|ip6|dns|dns4|dns6|dnsaddr)\/[^/]+\/(?:tcp|udp)\/(\d+)(?:\/[^/]+)*$/
  );
  if (!match) return false;
  const port = Number(match[1]);
  return Number.isInteger(port) && port > 0 && port <= 65_535;
}

export function normalizeRelayConfigurations(
  values: unknown
): RelayConfiguration[] {
  if (!Array.isArray(values))
    throw new Error("Relay configurations must be a list");
  const keys = new Set<string>();
  const urls = new Set<string>();
  const peers = new Set<string>();
  return values.map((value): RelayConfiguration => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Invalid relay configuration");
    const raw = value as Record<string, unknown>;
    if (
      typeof raw.key !== "string" ||
      !raw.key.trim() ||
      typeof raw.name !== "string"
    )
      throw new Error("Invalid relay key or name");
    if (keys.has(raw.key)) throw new Error("Duplicate relay key");
    keys.add(raw.key);
    if (raw.kind === "managed") {
      if (
        Object.keys(raw).some(
          (key) => !["key", "name", "kind", "discoveryUrl"].includes(key)
        )
      )
        throw new Error("Mixed or unknown managed relay fields");
      const discoveryUrl = canonicalDiscoveryUrl(raw.discoveryUrl as string);
      if (urls.has(discoveryUrl)) throw new Error("Duplicate discovery URL");
      urls.add(discoveryUrl);
      return { key: raw.key, name: raw.name, kind: "managed", discoveryUrl };
    }
    if (raw.kind === "explicit") {
      if (
        Object.keys(raw).some(
          (key) => !["key", "name", "kind", "peerId", "addresses"].includes(key)
        )
      )
        throw new Error("Mixed or unknown explicit relay fields");
      if (
        typeof raw.peerId !== "string" ||
        !raw.peerId ||
        !Array.isArray(raw.addresses) ||
        raw.addresses.length === 0
      )
        throw new Error("Invalid explicit relay");
      const addresses = raw.addresses.map((address) => {
        if (
          typeof address !== "string" ||
          !isCompleteRelayAddress(address, raw.peerId as string)
        )
          throw new Error(
            "Explicit relay requires a complete dialable address naming its Peer ID"
          );
        try {
          return multiaddr(address).toString();
        } catch {
          throw new Error("Invalid explicit multiaddr");
        }
      });
      if (peers.has(raw.peerId)) throw new Error("Duplicate explicit Peer ID");
      peers.add(raw.peerId);
      return {
        key: raw.key,
        name: raw.name,
        kind: "explicit",
        peerId: raw.peerId,
        addresses: [...new Set(addresses)],
      };
    }
    throw new Error("Unknown relay kind");
  });
}

export type RelayStatus =
  | "connecting"
  | "login_needed"
  | "ready"
  | "degraded"
  | "refused"
  | "retrying"
  | "conflict";
export type RelayState = {
  key: string;
  name: string;
  kind: RelayConfiguration["kind"];
  status: RelayStatus;
  peerId?: string;
  reason?: string;
  retryAt?: number;
  warning?: string;
};
export type DiscoveryDocument = {
  version: 1;
  relay: { peerId: string; addresses: string[] };
  validUntil: number;
};
/** Converts the Go wire format's UTC RFC3339 timestamp into epoch milliseconds. */
export function parseRelayTimestamp(value: unknown): number {
  if (typeof value !== "string")
    throw new Error("Expected RFC3339 UTC timestamp");
  const match = value.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/
  );
  if (!match) throw new Error("Expected RFC3339 UTC timestamp");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const millis = Number((match[7] ?? "").padEnd(3, "0").slice(0, 3));
  const timestamp = Date.UTC(
    year,
    month - 1,
    day,
    hour,
    minute,
    second,
    millis
  );
  const date = new Date(timestamp);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  )
    throw new Error("Invalid RFC3339 UTC timestamp");
  return timestamp;
}

export function normalizeDiscoveryResponse(raw: unknown): DiscoveryDocument {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid discovery response");
  const value = raw as Record<string, unknown>;
  if (
    value.version !== 1 ||
    !value.relay ||
    typeof value.relay !== "object" ||
    Array.isArray(value.relay)
  )
    throw new Error("Invalid discovery response");
  const relay = value.relay as Record<string, unknown>;
  if (
    typeof relay.peerId !== "string" ||
    !Array.isArray(relay.addresses) ||
    !relay.addresses.every((address) => typeof address === "string")
  )
    throw new Error("Invalid discovery response");
  return {
    version: 1,
    relay: { peerId: relay.peerId, addresses: relay.addresses as string[] },
    validUntil: parseRelayTimestamp(value.validUntil),
  };
}

export function normalizeRelayAuthResponse(raw: unknown): RelayAuthResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("Invalid relay auth response");
  const value = raw as Record<string, unknown>;
  if (
    value.ok !== true ||
    !Number.isSafeInteger(value.renewAfterMillis) ||
    (value.renewAfterMillis as number) <= 0
  )
    throw new Error("Invalid relay auth response");
  return {
    sessionExpiresAt: parseRelayTimestamp(value.sessionExpiresAt),
    renewAfterMillis: value.renewAfterMillis as number,
  };
}

export type ManagedRelayConnection = {
  verifiedPeerId: string;
  address?: string;
  initialAuthDeadlineMs?: number;
  readonly registrationExpiresAt?: number;
  observeRegistration?(listener: () => void): () => void;
  close(): Promise<void>;
};
export type ManagedRelayReservation = {
  /** Removes this relay listener and its keep-alive/redial ownership before connection closure. */ release(): Promise<void>;
};
export type RelayAuthResult = {
  sessionExpiresAt: number;
  renewAfterMillis: number;
};
export type RelayErrorCode =
  | "invalid_credentials"
  | "quota_exhausted"
  | "session_limit_exceeded"
  | "unsupported_protocol"
  | "temporarily_unavailable"
  | "rate_limited"
  | "authentication_failed";
export class RelayOperationError extends Error {
  constructor(
    public readonly code: RelayErrorCode,
    public readonly retryAfterMillis?: number
  ) {
    super(code);
  }
}
/** Structural setup/framing preference; runtime eligibility is applied separately. */
export function relayTransportPriority(address: string): number {
  if (address.includes("/webrtc-direct/")) return 2;
  if (/\/(?:wss?|tls\/ws)\/p2p\//.test(address)) return 1;
  return 0;
}

type RenewalStage = "access_token" | "authentication";
type RenewalDiagnostic =
  | {
      phase: "scheduled" | "timer_fired";
      scheduledAt: number;
      sessionExpiresAt: number;
    }
  | { phase: "started" | "token_unavailable" | "authenticating" | "succeeded" }
  | { phase: "failed"; stage: RenewalStage; reason: string };

export type RelayRenewalDiagnostic = RenewalDiagnostic & {
  at: number;
  transport: "tcp" | "wss" | "webrtc_direct" | "unknown";
};

const RENEWAL_DIAGNOSTIC_REASONS = new Set([
  "authentication_failed",
  "invalid_credentials",
  "quota_exhausted",
  "session_limit_exceeded",
  "unsupported_protocol",
  "temporarily_unavailable",
  "rate_limited",
  "deadline_exceeded",
  "relay_access_timeout",
  "relay_access_disconnected",
  "relay_access_unavailable",
  "invalid_auth_result",
]);

export type ManagedRelayAdapter = {
  accessToken(
    discoveryUrl: string,
    signal: AbortSignal,
    diagnostics?: RelayIncidentContext
  ): Promise<string | null>;
  discover(
    discoveryUrl: string,
    accessToken: string,
    signal: AbortSignal
  ): Promise<DiscoveryDocument>;
  supportsAddress(address: string): boolean;
  addressPriority?(address: string): number;
  dial(address: string, signal: AbortSignal): Promise<ManagedRelayConnection>;
  authenticate(
    connection: ManagedRelayConnection,
    accessToken: string,
    signal: AbortSignal
  ): Promise<RelayAuthResult>;
  reserve(
    connection: ManagedRelayConnection,
    signal: AbortSignal
  ): Promise<ManagedRelayReservation>;
  register(
    connection: ManagedRelayConnection,
    signedPeerRecord: Uint8Array,
    version: 2 | 1,
    signal: AbortSignal
  ): Promise<void>;
  signedPeerRecord(): Promise<Uint8Array>;
  eraseCredentials(discoveryUrl: string): Promise<void>;
  interactiveLogin(
    discoveryUrl: string,
    diagnostics?: RelayIncidentContext
  ): Promise<void>;
  openAccount(discoveryUrl: string): Promise<void>;
  unregister(
    connection: ManagedRelayConnection,
    signal: AbortSignal
  ): Promise<void>;
  onStateChange?(states: RelayState[]): void;
  onRenewalDiagnostic?(event: RelayRenewalDiagnostic): void;
  onIncident?(
    url: string,
    attempt: string | undefined,
    event: RelayIncidentEvent,
    configurationKey: string
  ): void;
  onIncidentConfigurations?(
    configurations: readonly RelayConfiguration[]
  ): void;
};

type RetrySchedule = {
  retryTimer?: ReturnType<typeof setTimeout>;
  retryAt: number;
  attempt: number;
};
type Entry = {
  config: RelayConfiguration;
  state: RelayState;
  generation: number;
  controller: AbortController;
  connection?: ManagedRelayConnection;
  stopRegistrationObservation?: () => void;
  reservation?: ManagedRelayReservation;
  rendezvousStatus?: "connecting" | "degraded" | "ready";
  rendezvousReason?: string;
  retryTimer?: ReturnType<typeof setTimeout>;
  authRetry: RetrySchedule;
  authFailure?: {
    status?: "login_needed" | "refused";
    reason?: string;
    warning?: string;
  };
  renewTimer?: ReturnType<typeof setTimeout>;
  renewAt?: number;
  authExpiryTimer?: ReturnType<typeof setTimeout>;
  authExpiresAt?: number;
  discoveryTimer?: ReturnType<typeof setTimeout>;
  discoveryAt?: number;
  discoveryFlight?: Promise<void>;
  discoveryAttempt: number;
  setupFlight?: Promise<void>;
  repairFlight?: Promise<void>;
  cleanupFlight?: Promise<void>;
  attempt: number;
  retryAt: number;
  minimumRetryAt: number;
  document?: DiscoveryDocument;
  renewFlight?: Promise<void>;
  incidentAttempt?: string;
};
const DEADLINES = {
  discovery: 10_000,
  dial: 20_000,
  auth: 10_000,
  reserve: 15_000,
  rendezvous: 12_000,
  shutdown: 15_000,
} as const;
// Discovery is issued for one minute by the relay's clock. Allow a small
// difference between clocks, while retaining at most one minute locally.
const DISCOVERY_MAX_LIFETIME_MS = 60_000;
const DISCOVERY_CLOCK_TOLERANCE_MS = 5_000;
const MAINTENANCE_RETRY = [5_000, 15_000, 30_000, 60_000, 300_000, 900_000];
const RETRY = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
const REPAIR_RETRY = [...RETRY, 60_000, 300_000, 900_000];

/** Shared managed-relay orchestration. The adapter owns the one existing host and all platform storage. */
export class ManagedRelayController {
  private readonly entries = new Map<string, Entry>();
  private readonly tokenFlights = new Map<string, Promise<string | null>>();
  private readonly peerClaims = new Map<string, Entry>();
  private setupActive = 0;
  private readonly setupQueue: Array<() => void> = [];
  private stopped = false;
  private activity: NetworkActivity = "active";
  private readonly desired = new Map<string, RelayConfiguration>();
  private readonly cleanupByKey = new Map<string, Promise<void>>();
  private readonly cleanupByEndpoint = new Map<string, Promise<void>>();
  constructor(
    private readonly adapter: ManagedRelayAdapter,
    private readonly random: () => number = Math.random,
    private readonly now: () => number = Date.now
  ) {}

  setActivity(activity: NetworkActivity): void {
    if (activity === this.activity) return;
    const wasAvailable = canAttemptNetwork(this.activity);
    this.activity = activity;
    for (const entry of this.entries.values()) {
      this.armDiscoveryRefresh(entry);
      if (!canAttemptNetwork(activity)) {
        if (entry.retryTimer) clearTimeout(entry.retryTimer);
        if (entry.authRetry.retryTimer)
          clearTimeout(entry.authRetry.retryTimer);
        entry.retryTimer = undefined;
        entry.authRetry.retryTimer = undefined;
      } else if (!wasAvailable) {
        this.resumeEntry(entry);
      }
    }
  }

  private resumeEntry(entry: Entry): void {
    if (
      entry.connection &&
      entry.authExpiresAt !== undefined &&
      entry.authExpiresAt <= this.now()
    ) {
      void this.connectionLost(entry.config.key, entry.connection);
      return;
    }
    if (entry.connection) {
      if (entry.authRetry.retryAt) {
        this.scheduleRetry(
          entry,
          () => this.refreshSession(entry.config.key),
          entry.authRetry
        );
      } else if (entry.renewAt !== undefined && entry.renewAt <= this.now()) {
        void this.renew(entry, true);
      }
      if (entry.rendezvousStatus !== "degraded") return;
    } else if (entry.state.status === "login_needed" || entry.cleanupFlight) {
      return;
    }
    const wasRefused = entry.state.status === "refused";
    entry.retryAt = wasRefused
      ? entry.retryAt
      : Math.max(
          entry.minimumRetryAt,
          entry.connection ? 0 : entry.authRetry.retryAt
        );
    this.scheduleRetry(entry, () =>
      entry.connection
        ? this.repairRendezvous(entry)
        : this.retry(entry.config.key)
    );
  }

  states(): RelayState[] {
    return [...this.entries.values()].map((entry) => {
      const { state, authExpiresAt, connection } = entry;
      if (
        connection &&
        authExpiresAt !== undefined &&
        authExpiresAt <= this.now() &&
        (state.status === "ready" || state.status === "degraded")
      )
        return { ...state, status: "connecting" };
      const registrationExpiresAt = connection?.registrationExpiresAt;
      if (
        registrationExpiresAt !== undefined &&
        registrationExpiresAt <= this.now() &&
        state.status === "ready"
      )
        return {
          ...state,
          status: "degraded",
          reason: "rendezvous_registration_expired",
        };
      return { ...state };
    });
  }
  configurations(): RelayConfiguration[] {
    return [...this.entries.values()].map(({ config }) =>
      structuredClone(config)
    );
  }
  /** Filters dial candidates without changing the signed reachability record. Direct routes remain eligible. */
  eligibleDialAddresses(addresses: string[]): string[] {
    const eligible = new Set(
      [...this.entries.values()]
        .filter(
          (entry) =>
            entry.connection &&
            entry.reservation &&
            (!entry.authExpiresAt || entry.authExpiresAt > this.now())
        )
        .map((entry) => entry.connection!.verifiedPeerId)
    );
    return addresses.filter((address) => {
      const match = address.match(/\/p2p\/([^/]+)\/p2p-circuit(?:\/|$)/);
      return !match || eligible.has(match[1]);
    });
  }

  private retryConflicts(): void {
    for (const entry of this.entries.values())
      if (entry.state.status === "conflict") void this.retry(entry.config.key);
  }
  private notify(states: RelayState[] = this.states()): void {
    try {
      this.adapter.onStateChange?.(states);
    } catch {
      /* An observer cannot interrupt ownership or resource cleanup. */
    }
  }
  private emit(entry: Entry, patch: Partial<RelayState>): void {
    entry.state = { ...entry.state, ...patch };
    this.notify();
  }
  private current(entry: Entry, generation: number): boolean {
    return (
      !this.stopped &&
      this.entries.get(entry.config.key) === entry &&
      entry.generation === generation
    );
  }
  private incident(
    entry: Entry,
    event: RelayIncidentEvent,
    newAttempt = false
  ) {
    if (entry.config.kind !== "managed" || !this.adapter.onIncident) return;
    try {
      if (newAttempt) entry.incidentAttempt = globalThis.crypto.randomUUID();
      this.adapter.onIncident(
        entry.config.discoveryUrl,
        entry.incidentAttempt,
        event,
        entry.config.key
      );
    } catch {
      // Diagnostics must not interrupt relay operations.
    }
  }

  private incidentContext(entry: Entry): RelayIncidentContext | undefined {
    const attempt = entry.incidentAttempt;
    if (!attempt || !this.adapter.onIncident) return;
    const generation = entry.generation;
    return {
      attempt,
      configurationKey: entry.config.key,
      record: (event) => {
        if (
          this.current(entry, generation) &&
          entry.incidentAttempt === attempt
        )
          this.incident(entry, event);
      },
    };
  }

  private incidentConfigurations() {
    try {
      this.adapter.onIncidentConfigurations?.([...this.desired.values()]);
    } catch {
      // Diagnostics must not interrupt configuration changes.
    }
  }

  signInActionRendered(key: string, endpoint: string): void {
    const entry = this.entries.get(key);
    if (
      entry?.config.kind === "managed" &&
      entry.config.discoveryUrl === endpoint &&
      entry.state.status === "login_needed"
    )
      this.incident(entry, { phase: "sign_in_action_rendered" });
  }

  private async deadline<T>(
    ms: number,
    parent: AbortSignal,
    operation: (signal: AbortSignal) => Promise<T>,
    onLateSuccess?: (value: T) => Promise<void>
  ): Promise<T> {
    const controller = new AbortController();
    let rejectAbort: ((error: Error) => void) | undefined;
    let expired = false;
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject;
    });
    const abort = () => {
      expired = true;
      controller.abort();
      rejectAbort?.(new Error("attempt_cancelled"));
    };
    parent.addEventListener("abort", abort, { once: true });
    if (parent.aborted) abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        aborted,
        operation(controller.signal).then(async (value) => {
          if (expired) await onLateSuccess?.(value);
          return value;
        }),
        new Promise<T>((_resolve, reject) => {
          timer = setTimeout(
            () => {
              expired = true;
              controller.abort();
              reject(new Error("deadline_exceeded"));
            },
            Math.max(0, ms)
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      parent.removeEventListener("abort", abort);
    }
  }
  private async token(entry: Entry): Promise<string | null> {
    const url = (
      entry.config as Extract<RelayConfiguration, { kind: "managed" }>
    ).discoveryUrl;
    const existing = this.tokenFlights.get(url);
    if (existing) return existing;
    const flight = this.deadline(
      DEADLINES.auth,
      entry.controller.signal,
      (signal) =>
        this.adapter.accessToken(url, signal, this.incidentContext(entry))
    );
    this.tokenFlights.set(url, flight);
    try {
      return await flight;
    } finally {
      if (this.tokenFlights.get(url) === flight) this.tokenFlights.delete(url);
    }
  }
  private setup(entry: Entry): Promise<void> {
    if (!canAttemptNetwork(this.activity)) return Promise.resolve();
    if (entry.setupFlight) return entry.setupFlight;
    const flight = this.setupSlot(() => this.attempt(entry));
    entry.setupFlight = flight;
    void flight.finally(() => {
      if (entry.setupFlight === flight) entry.setupFlight = undefined;
    });
    return flight;
  }
  private clearTimers(entry: Entry): void {
    entry.stopRegistrationObservation?.();
    entry.stopRegistrationObservation = undefined;
    if (entry.retryTimer) clearTimeout(entry.retryTimer);
    if (entry.authRetry.retryTimer) clearTimeout(entry.authRetry.retryTimer);
    entry.authRetry.retryTimer = undefined;
    if (entry.renewTimer) clearTimeout(entry.renewTimer);
    if (entry.authExpiryTimer) clearTimeout(entry.authExpiryTimer);
    if (entry.discoveryTimer) clearTimeout(entry.discoveryTimer);
    entry.discoveryFlight = undefined;
    entry.repairFlight = undefined;
    entry.discoveryAt = undefined;
    entry.renewAt = undefined;
    entry.retryTimer =
      entry.renewTimer =
      entry.authExpiryTimer =
      entry.discoveryTimer =
        undefined;
  }
  private async setupSlot<T>(work: () => Promise<T>): Promise<T> {
    if (this.setupActive >= 4)
      await new Promise<void>((resolve) => this.setupQueue.push(resolve));
    this.setupActive++;
    try {
      return await work();
    } finally {
      this.setupActive--;
      this.setupQueue.shift()?.();
    }
  }
  private endpointIdentity(config: RelayConfiguration): string {
    return config.kind === "managed"
      ? `managed:${config.discoveryUrl}`
      : `explicit:${config.peerId}`;
  }
  private sameEndpoint(
    left: RelayConfiguration,
    right: RelayConfiguration
  ): boolean {
    return this.endpointIdentity(left) === this.endpointIdentity(right);
  }
  private detachEntry(entry: Entry, eraseCredentials: boolean): Promise<void> {
    if (this.entries.get(entry.config.key) !== entry)
      return this.cleanupByKey.get(entry.config.key) ?? Promise.resolve();
    this.entries.delete(entry.config.key);
    entry.generation++;
    entry.controller.abort();
    this.clearTimers(entry);
    const peerId = entry.state.peerId;
    const connection = entry.connection;
    entry.connection = undefined;
    const cleanup = (async () => {
      try {
        await entry.cleanupFlight;
        await entry.setupFlight;
        if (connection) {
          try {
            if (canAttemptNetwork(this.activity))
              await this.deadline(
                DEADLINES.rendezvous,
                new AbortController().signal,
                (signal) => this.adapter.unregister(connection, signal)
              );
          } catch {
            /* cleanup best effort */
          }
          await entry.reservation?.release().catch(() => undefined);
          await connection.close().catch(() => undefined);
        }
      } finally {
        if (peerId && this.peerClaims.get(peerId) === entry) {
          this.peerClaims.delete(peerId);
          this.retryConflicts();
        }
      }
      if (eraseCredentials && entry.config.kind === "managed")
        await this.adapter.eraseCredentials(entry.config.discoveryUrl);
    })();
    const key = entry.config.key;
    const endpoint = this.endpointIdentity(entry.config);
    this.cleanupByKey.set(key, cleanup);
    this.cleanupByEndpoint.set(endpoint, cleanup);
    this.notify();
    void cleanup
      .finally(() => {
        if (this.cleanupByKey.get(key) === cleanup)
          this.cleanupByKey.delete(key);
      })
      .catch(() => undefined);
    void cleanup
      .then(() => {
        if (this.cleanupByEndpoint.get(endpoint) === cleanup)
          this.cleanupByEndpoint.delete(endpoint);
      })
      .catch(() => undefined);
    return cleanup;
  }
  private async addAfterCleanup(config: RelayConfiguration): Promise<void> {
    const key = config.key;
    const endpoint = this.endpointIdentity(config);
    const pending = [
      this.cleanupByKey.get(key),
      this.cleanupByEndpoint.get(endpoint),
    ].filter((value): value is Promise<void> => Boolean(value));
    await Promise.all(pending);
    if (
      this.stopped ||
      this.desired.get(key) !== config ||
      this.entries.has(key)
    )
      return;
    const entry: Entry = {
      config,
      state: {
        key,
        name: config.name,
        kind: config.kind,
        status: "connecting",
      },
      generation: 0,
      controller: new AbortController(),
      attempt: 0,
      retryAt: 0,
      discoveryAttempt: 0,
      minimumRetryAt: 0,
      authRetry: { attempt: 0, retryAt: 0 },
    };
    this.entries.set(key, entry);
    this.notify();
    await this.setup(entry);
  }
  async setConfigurations(values: unknown): Promise<void> {
    const configs = normalizeRelayConfigurations(values);
    this.stopped = false;
    this.desired.clear();
    for (const config of configs) this.desired.set(config.key, config);
    this.incidentConfigurations();
    const cleanups: Promise<void>[] = [];
    for (const entry of [...this.entries.values()]) {
      const next = this.desired.get(entry.config.key);
      if (!next || !this.sameEndpoint(entry.config, next)) {
        cleanups.push(this.detachEntry(entry, true));
      } else {
        entry.config = next;
        this.emit(entry, { name: next.name });
      }
    }
    const additions = configs
      .filter((config) => !this.entries.has(config.key))
      .map((config) => this.addAfterCleanup(config));
    await Promise.all([...cleanups, ...additions]);
  }
  async remove(key: string): Promise<void> {
    this.desired.delete(key);
    this.incidentConfigurations();
    const entry = this.entries.get(key);
    if (entry) await this.detachEntry(entry, true);
    else await this.cleanupByKey.get(key);
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.desired.clear();
    const cleanups = [...this.entries.values()].map((entry) =>
      this.detachEntry(entry, false)
    );
    this.notify([]);
    await this.deadline(
      DEADLINES.shutdown,
      new AbortController().signal,
      async () => {
        await Promise.all([...cleanups, ...this.cleanupByKey.values()]);
      }
    );
  }
  async connectionLost(
    key: string,
    connection?: ManagedRelayConnection
  ): Promise<void> {
    const entry = this.entries.get(key);
    if (
      !entry ||
      !entry.connection ||
      (connection && entry.connection !== connection)
    )
      return;
    const generation = ++entry.generation;
    entry.controller.abort();
    this.clearTimers(entry);
    const owned = entry.connection;
    const reservation = entry.reservation;
    entry.connection = undefined;
    entry.reservation = undefined;
    if (entry.state.status !== "login_needed")
      this.emit(entry, { status: "connecting" });
    const cleanup = (async () => {
      await reservation?.release().catch(() => undefined);
      await owned.close().catch(() => undefined);
    })();
    entry.cleanupFlight = cleanup;
    await cleanup;
    if (entry.cleanupFlight === cleanup) entry.cleanupFlight = undefined;
    if (!this.current(entry, generation)) return;
    if (entry.state.peerId && this.peerClaims.get(entry.state.peerId) === entry)
      this.peerClaims.delete(entry.state.peerId);
    this.retryConflicts();
    if (entry.state.status === "login_needed") {
      this.emit(entry, { status: "login_needed" });
      return;
    }
    this.failure(entry, new Error("connection_lost"));
  }
  async refreshSession(key: string): Promise<void> {
    const entry = this.entries.get(key);
    if (entry && this.now() >= entry.authRetry.retryAt) await this.renew(entry);
  }
  async requestLogin(key: string): Promise<RelayState> {
    const entry = this.entries.get(key);
    if (!entry) throw new Error("relay_not_found");
    if (entry.config.kind !== "managed")
      throw new Error("relay_login_not_supported");
    try {
      this.incident(entry, { phase: "trigger", trigger: "sign_in" }, true);
      await this.adapter.interactiveLogin(
        entry.config.discoveryUrl,
        this.incidentContext(entry)
      );
    } catch (error) {
      if (this.entries.get(key) !== entry) throw new Error("relay_not_found");
      this.incident(entry, {
        phase: "refresh_failed",
        reason: error instanceof RelayAccessError ? error.code : "unknown",
      });
      if (
        !(error instanceof RelayAccessError) ||
        !error.canResumeLoginGrantExchange
      )
        throw error;
      if (entry.connection)
        this.renewalFailure(entry, entry.connection, "access_token", error);
      else this.failure(entry, error);
      return { ...entry.state };
    }
    if (this.entries.get(key) !== entry) throw new Error("relay_not_found");
    if (entry.connection) {
      entry.authRetry.retryAt = 0;
      await this.renew(entry);
    } else await this.retry(key);
    if (this.entries.get(key) !== entry) throw new Error("relay_not_found");
    return { ...entry.state };
  }
  async manageAccount(key: string): Promise<void> {
    const entry = this.entries.get(key);
    if (!entry) throw new Error("relay_not_found");
    if (entry.config.kind !== "managed")
      throw new Error("relay_account_not_supported");
    await this.adapter.openAccount(entry.config.discoveryUrl);
  }
  async retry(key: string): Promise<void> {
    const entry = this.entries.get(key);
    if (!entry) throw new Error("relay_not_found");
    if (!canAttemptNetwork(this.activity) || entry.state.status === "ready")
      return;
    if (
      entry.connection &&
      entry.config.kind === "managed" &&
      entry.state.status !== "degraded"
    ) {
      await this.refreshSession(key);
      return;
    }
    const remaining = entry.retryAt - this.now();
    if (remaining > 0) {
      log.observeNetworkWork("Network work deferred", "requested", "backoff", {
        waitMs: Math.ceil(remaining),
      });
      return;
    }
    if (entry.retryTimer) clearTimeout(entry.retryTimer);
    entry.retryTimer = undefined;
    if (entry.state.status === "degraded" && entry.connection) {
      await this.repairRendezvous(entry);
      return;
    }
    await this.setup(entry);
  }
  private checkNetworkActivity(): void {
    if (!canAttemptNetwork(this.activity))
      throw new Error("network_unavailable");
  }
  private async attempt(entry: Entry): Promise<void> {
    if (
      !canAttemptNetwork(this.activity) ||
      this.stopped ||
      this.entries.get(entry.config.key) !== entry
    )
      return;
    const generation = ++entry.generation;
    entry.controller.abort();
    entry.controller = new AbortController();
    this.emit(entry, {
      status: "connecting",
      reason: undefined,
      retryAt: undefined,
    });
    this.incident(entry, { phase: "trigger", trigger: "connecting" }, true);
    let connection: ManagedRelayConnection | undefined;
    let authResult: RelayAuthResult | undefined;
    try {
      let peerId: string;
      let addresses: string[];
      let accessToken: string | null = null;
      if (entry.config.kind === "managed") {
        accessToken = await this.token(entry);
        if (!this.current(entry, generation)) return;
        this.checkNetworkActivity();
        if (!accessToken) {
          this.loginNeeded(entry, "credential_missing");
          return;
        }
        let document = entry.document;
        if (!document || document.validUntil <= this.now()) {
          document = await this.deadline(
            DEADLINES.discovery,
            entry.controller.signal,
            (signal) =>
              this.adapter.discover(
                (
                  entry.config as Extract<
                    RelayConfiguration,
                    { kind: "managed" }
                  >
                ).discoveryUrl,
                accessToken!,
                signal
              )
          );
          if (!this.current(entry, generation)) return;
          document = this.validateDocument(document);
          entry.document = document;
        }
        peerId = document.relay.peerId;
        addresses = document.relay.addresses;
      } else {
        peerId = entry.config.peerId;
        addresses = entry.config.addresses;
      }
      const owner = this.peerClaims.get(peerId);
      if (owner && owner !== entry) {
        this.emit(entry, {
          status: "conflict",
          peerId,
          reason: `Peer ID already used by ${owner.config.key}`,
        });
        return;
      }
      this.peerClaims.set(peerId, entry);
      this.emit(entry, { peerId });
      const selected = await this.selectConnection(
        entry,
        addresses
          .filter((address) => this.adapter.supportsAddress(address))
          .sort(
            (left, right) =>
              (this.adapter.addressPriority?.(left) ??
                relayTransportPriority(left)) -
              (this.adapter.addressPriority?.(right) ??
                relayTransportPriority(right))
          ),
        peerId,
        accessToken,
        generation
      );
      connection = selected.connection;
      authResult = selected.authResult;
      entry.reservation = selected.reservation;
      if (!this.current(entry, generation)) {
        await selected.reservation.release().catch(() => undefined);
        await connection.close().catch(() => undefined);
        return;
      }
      entry.connection = connection;
      entry.stopRegistrationObservation = connection.observeRegistration?.(
        () => {
          if (
            this.current(entry, generation) &&
            entry.connection === connection
          )
            this.notify();
        }
      );
      entry.discoveryAttempt = 0;
      entry.discoveryAt = entry.document?.validUntil;
      this.armDiscoveryRefresh(entry);
      entry.rendezvousStatus = "connecting";
      entry.rendezvousReason = undefined;
      entry.authFailure = undefined;
      entry.authRetry.retryAt = 0;
      entry.authRetry.attempt = 0;
      if (authResult) {
        this.incident(entry, { phase: "authenticated" });
        this.scheduleRenewal(entry, connection, authResult);
      }
      await this.register(entry, connection);
      if (!this.current(entry, generation)) return;
      this.rendezvousEstablished(entry);
    } catch (error) {
      if (connection && entry.connection !== connection)
        await connection.close().catch(() => undefined);
      if (!this.current(entry, generation)) return;
      if (
        entry.connection !== connection &&
        entry.state.peerId &&
        this.peerClaims.get(entry.state.peerId) === entry
      )
        this.peerClaims.delete(entry.state.peerId);
      this.retryConflicts();
      if (
        error instanceof Error &&
        (error.message === "all_address_dials_failed" ||
          error.message === "dial_deadline_exceeded")
      )
        entry.document = undefined;
      this.failure(entry, error, entry.connection === connection);
    }
  }
  private armDiscoveryRefresh(entry: Entry): void {
    if (entry.discoveryTimer) clearTimeout(entry.discoveryTimer);
    entry.discoveryTimer = undefined;
    if (
      this.activity !== "active" ||
      this.stopped ||
      !entry.connection ||
      entry.discoveryAt === undefined ||
      entry.discoveryFlight
    )
      return;
    const generation = entry.generation;
    const timer = setTimeout(
      () => {
        if (entry.discoveryTimer !== timer || !this.current(entry, generation))
          return;
        entry.discoveryTimer = undefined;
        const flight = this.refreshDiscovery(entry);
        entry.discoveryFlight = flight;
        void flight.finally(() => {
          if (entry.discoveryFlight !== flight) return;
          entry.discoveryFlight = undefined;
          if (this.current(entry, generation)) this.armDiscoveryRefresh(entry);
        });
      },
      Math.ceil(Math.max(0, entry.discoveryAt - this.now()))
    );
    entry.discoveryTimer = timer;
  }
  private async refreshDiscovery(entry: Entry): Promise<void> {
    if (
      entry.config.kind !== "managed" ||
      this.entries.get(entry.config.key) !== entry ||
      this.activity !== "active" ||
      this.stopped
    )
      return;
    const generation = entry.generation;
    try {
      const token = await this.token(entry);
      if (!this.current(entry, generation) || this.activity !== "active")
        return;
      if (!token) {
        throw new RelayAccessError("credential_missing");
      }
      let document = await this.deadline(
        DEADLINES.discovery,
        entry.controller.signal,
        (signal) =>
          this.adapter.discover(
            (entry.config as Extract<RelayConfiguration, { kind: "managed" }>)
              .discoveryUrl,
            token,
            signal
          )
      );
      if (!this.current(entry, generation)) return;
      document = this.validateDocument(document);
      entry.document = document;
      entry.discoveryAttempt = 0;
      entry.discoveryAt = document.validUntil;
      if (
        entry.connection &&
        entry.connection.verifiedPeerId !== document.relay.peerId
      )
        this.emit(entry, {
          warning:
            "Relay identity changed; current session remains active until reconnect",
        });
    } catch (error) {
      if (!this.current(entry, generation)) return;
      if (error instanceof RelayAccessError && error.requiresLogin) {
        entry.discoveryAt = undefined;
        this.loginNeeded(entry, error.code);
        return;
      }
      const code = error instanceof Error ? error.message : "discovery_failed";
      this.emit(entry, { warning: `Discovery refresh failed: ${code}` });
      const hint =
        error instanceof RelayOperationError
          ? (error.retryAfterMillis ?? 0)
          : 0;
      entry.discoveryAt =
        this.now() +
        Math.max(
          hint,
          MAINTENANCE_RETRY[
            Math.min(entry.discoveryAttempt++, MAINTENANCE_RETRY.length - 1)
          ]
        );
    }
  }
  private validateDocument(document: DiscoveryDocument): DiscoveryDocument {
    const now = this.now();
    if (
      !document ||
      document.version !== 1 ||
      !document.relay ||
      typeof document.relay.peerId !== "string" ||
      !document.relay.peerId ||
      !Array.isArray(document.relay.addresses) ||
      document.relay.addresses.length === 0 ||
      !Number.isFinite(document.validUntil) ||
      document.validUntil <= now ||
      document.validUntil >
        now + DISCOVERY_MAX_LIFETIME_MS + DISCOVERY_CLOCK_TOLERANCE_MS
    )
      throw new Error("invalid_discovery");
    for (const address of document.relay.addresses) {
      if (
        typeof address !== "string" ||
        !isCompleteRelayAddress(address, document.relay.peerId)
      )
        throw new Error("invalid_discovery_address");
      try {
        multiaddr(address);
      } catch {
        throw new Error("invalid_discovery_address");
      }
    }
    return {
      ...document,
      validUntil: Math.min(
        document.validUntil,
        now + DISCOVERY_MAX_LIFETIME_MS
      ),
    };
  }
  private async selectConnection(
    entry: Entry,
    addresses: string[],
    expectedPeerId: string,
    accessToken: string | null,
    generation: number
  ): Promise<{
    connection: ManagedRelayConnection;
    reservation: ManagedRelayReservation;
    authResult?: RelayAuthResult;
  }> {
    if (addresses.length === 0) throw new Error("no_supported_addresses");
    // Serial owned attempts avoid stock libp2p's same-Peer-ID dial joining.
    // Each route gets its own bounded dial, auth and reservation opportunity.
    for (const address of addresses) {
      this.checkNetworkActivity();
      if (!this.current(entry, generation))
        throw new Error("attempt_cancelled");
      let connection: ManagedRelayConnection | undefined;
      try {
        connection = await this.deadline(
          DEADLINES.dial,
          entry.controller.signal,
          (signal) => this.adapter.dial(address, signal),
          (late) => late.close().catch(() => undefined)
        );
        if (!this.current(entry, generation))
          throw new Error("attempt_cancelled");
        if (connection.verifiedPeerId !== expectedPeerId)
          throw new Error("relay_peer_mismatch");
        let authResult: RelayAuthResult | undefined;
        this.checkNetworkActivity();
        if (accessToken !== null) {
          authResult = await this.deadline(
            Math.min(
              DEADLINES.auth,
              Math.max(
                0,
                (connection.initialAuthDeadlineMs ?? Infinity) - this.now()
              )
            ),
            entry.controller.signal,
            (signal) =>
              this.adapter.authenticate(connection!, accessToken, signal)
          );
          this.validateAuthResult(authResult);
        }
        if (!this.current(entry, generation))
          throw new Error("attempt_cancelled");
        this.checkNetworkActivity();
        const reservation = await this.deadline(
          DEADLINES.reserve,
          entry.controller.signal,
          (signal) => this.adapter.reserve(connection!, signal),
          (late) => late.release().catch(() => undefined)
        );
        return { connection, reservation, authResult };
      } catch (error) {
        await connection?.close().catch(() => undefined);
        // Relay-auth and service refusals are authoritative across transports.
        if (error instanceof RelayOperationError) throw error;
      }
    }
    throw new Error("all_address_dials_failed");
  }
  private async compensateLateRegistration(
    entry: Entry,
    connection: ManagedRelayConnection,
    generation: number
  ): Promise<void> {
    if (this.current(entry, generation) && entry.connection === connection) {
      this.rendezvousEstablished(entry);
      return;
    }
    try {
      await this.deadline(
        DEADLINES.rendezvous,
        new AbortController().signal,
        (signal) => this.adapter.unregister(connection, signal)
      );
    } catch {
      /* remote lease also expires when the owned connection closes */
    }
  }
  private async register(
    entry: Entry,
    connection: ManagedRelayConnection
  ): Promise<void> {
    const generation = entry.generation;
    await this.deadline(
      DEADLINES.rendezvous,
      entry.controller.signal,
      async (signal) => {
        const record = await this.adapter.signedPeerRecord();
        this.checkNetworkActivity();
        if (!this.current(entry, generation) || entry.connection !== connection)
          return;
        try {
          await this.adapter.register(connection, record, 2, signal);
        } catch (error) {
          if (
            !(error instanceof RelayOperationError) ||
            error.code !== "unsupported_protocol"
          )
            throw error;
          this.checkNetworkActivity();
          await this.adapter.register(connection, record, 1, signal);
        }
      },
      () => this.compensateLateRegistration(entry, connection, generation)
    );
    if (!this.current(entry, generation) || entry.connection !== connection) {
      await this.compensateLateRegistration(entry, connection, generation);
    }
  }
  private publishSessionState(entry: Entry): void {
    this.emit(entry, {
      status:
        entry.authFailure?.status ?? entry.rendezvousStatus ?? "connecting",
      reason: entry.authFailure?.reason ?? entry.rendezvousReason,
      warning: entry.authFailure?.warning,
      retryAt: entry.authFailure
        ? entry.authRetry.retryAt || undefined
        : entry.rendezvousStatus === "degraded"
          ? entry.retryAt
          : undefined,
    });
  }
  private rendezvousEstablished(entry: Entry): void {
    entry.rendezvousStatus = "ready";
    entry.rendezvousReason = undefined;
    if (entry.retryTimer) clearTimeout(entry.retryTimer);
    entry.retryTimer = undefined;
    entry.retryAt = 0;
    entry.minimumRetryAt = 0;
    entry.attempt = 0;
    this.publishSessionState(entry);
  }
  private repairRendezvous(entry: Entry): Promise<void> {
    if (entry.repairFlight) return entry.repairFlight;
    const flight = this.runRendezvousRepair(entry);
    entry.repairFlight = flight;
    void flight.finally(() => {
      if (entry.repairFlight === flight) entry.repairFlight = undefined;
    });
    return flight;
  }

  private async runRendezvousRepair(entry: Entry): Promise<void> {
    const connection = entry.connection;
    const generation = entry.generation;
    if (!connection) return;
    try {
      await this.register(entry, connection);
      if (!this.current(entry, generation) || entry.connection !== connection)
        return;
      this.rendezvousEstablished(entry);
    } catch (error) {
      if (!this.current(entry, generation) || entry.connection !== connection)
        return;
      this.failure(entry, error, true);
    }
  }
  private validateAuthResult(result: RelayAuthResult): void {
    if (
      !result ||
      !Number.isFinite(result.sessionExpiresAt) ||
      result.sessionExpiresAt <= this.now() ||
      result.sessionExpiresAt > this.now() + 900_000 ||
      !Number.isFinite(result.renewAfterMillis) ||
      result.renewAfterMillis <= 0 ||
      result.renewAfterMillis > 900_000
    )
      throw new Error("invalid_auth_result");
  }
  private reportRenewal(
    connection: ManagedRelayConnection,
    event: RenewalDiagnostic
  ): void {
    const address = connection.address;
    this.adapter.onRenewalDiagnostic?.({
      ...event,
      at: this.now(),
      transport: address?.includes("/webrtc-direct/")
        ? "webrtc_direct"
        : address && /\/(?:wss?|tls\/ws)\/p2p\//.test(address)
          ? "wss"
          : address?.includes("/tcp/")
            ? "tcp"
            : "unknown",
    });
  }
  private scheduleRenewal(
    entry: Entry,
    connection: ManagedRelayConnection,
    result: RelayAuthResult
  ): void {
    entry.authExpiresAt = result.sessionExpiresAt;
    if (entry.renewTimer) clearTimeout(entry.renewTimer);
    if (entry.authExpiryTimer) clearTimeout(entry.authExpiryTimer);
    const generation = entry.generation;
    const ownsSession = () =>
      this.current(entry, generation) && entry.connection === connection;
    const armExpiry = () => {
      const timer = setTimeout(
        () => {
          if (entry.authExpiryTimer !== timer || !ownsSession()) return;
          if (this.now() < result.sessionExpiresAt) armExpiry();
          else {
            this.incident(entry, {
              phase: "trigger",
              trigger: "session_expiry",
              ...timing,
            });
            void this.connectionLost(entry.config.key, connection);
          }
        },
        Math.max(0, result.sessionExpiresAt - this.now())
      );
      entry.authExpiryTimer = timer;
    };
    armExpiry();
    const now = this.now();
    const delay = Math.max(
      0,
      Math.min(result.renewAfterMillis, result.sessionExpiresAt - now)
    );
    const timing = {
      scheduledAt: now + delay,
      sessionExpiresAt: result.sessionExpiresAt,
    };
    entry.renewAt = timing.scheduledAt;
    const timer = setTimeout(() => {
      if (entry.renewTimer !== timer || !ownsSession()) return;
      this.incident(
        entry,
        { phase: "trigger", trigger: "renewal_timer", ...timing },
        !entry.renewFlight
      );
      this.reportRenewal(connection, { phase: "timer_fired", ...timing });
      if (this.now() >= result.sessionExpiresAt)
        void this.connectionLost(entry.config.key, connection);
      else if (canAttemptNetwork(this.activity)) void this.renew(entry, true);
    }, delay);
    entry.renewTimer = timer;
    this.incident(entry, {
      phase: "trigger",
      trigger: "renewal_scheduled",
      ...timing,
    });
    this.reportRenewal(connection, { phase: "scheduled", ...timing });
  }
  private async renew(entry: Entry, timed = false): Promise<void> {
    if (!canAttemptNetwork(this.activity)) return;
    if (entry.renewFlight) return entry.renewFlight;
    const connection = entry.connection;
    const generation = entry.generation;
    if (!connection || entry.config.kind !== "managed") return;
    if (
      entry.authExpiresAt !== undefined &&
      entry.authExpiresAt <= this.now()
    ) {
      await this.connectionLost(entry.config.key, connection);
      return;
    }
    if (!timed)
      this.incident(entry, { phase: "trigger", trigger: "renewal" }, true);
    this.reportRenewal(connection, { phase: "started" });
    const flight = (async () => {
      let stage: RenewalStage = "access_token";
      try {
        const token = await this.token(entry);
        if (!this.current(entry, generation) || entry.connection !== connection)
          return;
        if (!canAttemptNetwork(this.activity)) return;
        if (!token) {
          this.reportRenewal(connection, { phase: "token_unavailable" });
          this.loginNeeded(entry, "credential_missing");
          return;
        }
        stage = "authentication";
        this.reportRenewal(connection, { phase: "authenticating" });
        const result = await this.deadline(
          DEADLINES.auth,
          entry.controller.signal,
          (signal) => this.adapter.authenticate(connection, token, signal)
        );
        if (!this.current(entry, generation) || entry.connection !== connection)
          return;
        this.validateAuthResult(result);
        this.incident(entry, { phase: "authenticated" });
        this.reportRenewal(connection, { phase: "succeeded" });
        this.scheduleRenewal(entry, connection, result);
        if (entry.authRetry.retryTimer)
          clearTimeout(entry.authRetry.retryTimer);
        entry.authRetry.retryTimer = undefined;
        entry.authRetry.retryAt = 0;
        entry.authRetry.attempt = 0;
        entry.authFailure = undefined;
        this.publishSessionState(entry);
        if (entry.rendezvousStatus === "degraded" && !entry.retryTimer)
          this.scheduleRetry(entry, () => this.repairRendezvous(entry));
      } catch (error) {
        if (!this.current(entry, generation) || entry.connection !== connection)
          return;
        this.renewalFailure(entry, connection, stage, error);
      }
    })();
    entry.renewFlight = flight;
    try {
      await flight;
    } finally {
      entry.renewFlight = undefined;
    }
  }
  private renewalFailure(
    entry: Entry,
    connection: ManagedRelayConnection,
    stage: RenewalStage,
    error: unknown
  ): void {
    const code =
      error instanceof RelayOperationError
        ? error.code
        : error instanceof Error
          ? error.message
          : "unknown_error";
    this.reportRenewal(connection, {
      phase: "failed",
      stage,
      reason:
        error instanceof RelayAccessError ||
        RENEWAL_DIAGNOSTIC_REASONS.has(code)
          ? code
          : "unexpected_failure",
    });
    if (
      (error instanceof RelayAccessError && error.requiresLogin) ||
      code === "invalid_credentials" ||
      code === "authentication_failed"
    ) {
      this.loginNeeded(entry, code);
      return;
    }
    const refusal =
      code === "quota_exhausted" || code === "session_limit_exceeded";
    const backoff = refusal
      ? 300_000 * (0.8 + this.random() * 0.4)
      : RETRY[Math.min(entry.authRetry.attempt++, RETRY.length - 1)] *
        (0.5 + this.random() * 0.5);
    const hint =
      error instanceof RelayOperationError ? (error.retryAfterMillis ?? 0) : 0;
    const delay = Math.ceil(Math.max(backoff, hint));
    entry.authRetry.retryAt = this.now() + delay;
    entry.authFailure = {
      status: refusal ? "refused" : undefined,
      reason: refusal || error instanceof RelayAccessError ? code : undefined,
      warning: refusal
        ? undefined
        : "Renewal failed; retrying while the current session remains valid",
    };
    this.publishSessionState(entry);
    this.incident(entry, { phase: "retry_scheduled", reason: code });
    this.scheduleRetry(
      entry,
      () => this.refreshSession(entry.config.key),
      entry.authRetry
    );
  }
  private loginNeeded(entry: Entry, reason: string): void {
    this.incident(entry, { phase: "sign_in_required", reason });
    if (!entry.connection) {
      this.emit(entry, { status: "login_needed", reason, retryAt: undefined });
      return;
    }
    if (entry.authRetry.retryTimer) clearTimeout(entry.authRetry.retryTimer);
    entry.authRetry.retryTimer = undefined;
    entry.authRetry.retryAt = 0;
    entry.authFailure = {
      status: "login_needed",
      reason,
      warning: "Existing session remains valid until expiry",
    };
    this.publishSessionState(entry);
  }

  private scheduleRetry(
    entry: Entry,
    retry: () => Promise<void>,
    schedule: RetrySchedule = entry
  ): void {
    if (schedule.retryTimer) clearTimeout(schedule.retryTimer);
    const generation = entry.generation;
    if (!this.current(entry, generation) || !canAttemptNetwork(this.activity))
      return;
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      const waitMs = Math.ceil(Math.max(0, schedule.retryAt - this.now()));
      log.observeNetworkWork(
        "Relay retry scheduled",
        "relay-retry",
        "backoff",
        {
          waitMs,
        }
      );
      timer = setTimeout(() => {
        if (!this.current(entry, generation) || schedule.retryTimer !== timer)
          return;
        schedule.retryTimer = undefined;
        log.observeNetworkWork("Relay retry check", "relay-retry", "checked");
        // Wall-clock changes can make a timer fire before the authoritative
        // minimum wait. Keep automatic recovery armed without weakening it.
        if (this.now() < schedule.retryAt) {
          log.observeNetworkWork(
            "Network work deferred",
            "relay-retry",
            "backoff"
          );
          arm();
        } else if (canAttemptNetwork(this.activity)) void retry();
      }, waitMs);
      schedule.retryTimer = timer;
    };
    arm();
  }
  private failure(entry: Entry, error: unknown, rendezvousOnly = false): void {
    const code =
      error instanceof RelayOperationError
        ? error.code
        : error instanceof Error
          ? error.message
          : "unknown_error";
    const repairingRendezvous = rendezvousOnly && Boolean(entry.connection);
    if (repairingRendezvous) {
      entry.rendezvousStatus = "degraded";
      entry.rendezvousReason = code;
    }
    if (
      (error instanceof RelayAccessError && error.requiresLogin) ||
      code === "invalid_credentials" ||
      code === "authentication_failed"
    ) {
      this.loginNeeded(entry, code);
      return;
    }
    const refusal =
      code === "quota_exhausted" || code === "session_limit_exceeded";
    const backoff = refusal
      ? 300_000 * (0.8 + this.random() * 0.4)
      : REPAIR_RETRY[Math.min(entry.attempt++, REPAIR_RETRY.length - 1)] *
        (0.5 + this.random() * 0.5);
    const hint =
      error instanceof RelayOperationError ? (error.retryAfterMillis ?? 0) : 0;
    const delay = Math.ceil(Math.max(backoff, hint));
    entry.minimumRetryAt = Math.max(
      entry.minimumRetryAt,
      hint > 0 ? this.now() + hint : 0
    );
    entry.retryAt = Math.max(
      this.now() + delay,
      repairingRendezvous ? 0 : entry.authRetry.retryAt
    );
    if (repairingRendezvous) this.publishSessionState(entry);
    else
      this.emit(entry, {
        status: refusal ? "refused" : "retrying",
        reason: code,
        retryAt: entry.retryAt,
      });
    this.incident(entry, { phase: "retry_scheduled", reason: code });
    this.scheduleRetry(
      entry,
      repairingRendezvous
        ? () => this.repairRendezvous(entry)
        : () => this.retry(entry.config.key)
    );
  }
}

/** New-model settings only. The adapter never reads legacy relayAddresses here. */
export type ManagedRelayConfigurationStore = {
  readNewModel(): Promise<unknown | null>;
  writeNewModel(configurations: RelayConfiguration[]): Promise<void>;
};

export async function loadManagedRelayConfigurations(
  store: ManagedRelayConfigurationStore
): Promise<RelayConfiguration[]> {
  const values = await store.readNewModel();
  return values == null ? [] : normalizeRelayConfigurations(values);
}

export async function saveManagedRelayConfigurations(
  store: ManagedRelayConfigurationStore,
  values: unknown
): Promise<RelayConfiguration[]> {
  const normalized = normalizeRelayConfigurations(values);
  await store.writeNewModel(normalized);
  return normalized;
}
