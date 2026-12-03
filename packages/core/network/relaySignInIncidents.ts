import type { RelayConfiguration } from "./managedRelays.js";

const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const LEAD_ROWS = 18;
const LATER_ROWS = 24;
const IO_WAIT_MS = 2_000;
const MAX_TIMER_MS = 2_147_483_647;
const localReference =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const locatorPattern = /^[a-f0-9]{64}$/;

const reasons = {
  credential_missing: "No local credential",
  credential_lost: "Local credential lost",
  credential_storage_unavailable: "Local credential store unavailable",
  relay_refused_refresh: "Relay refused refresh",
  invalid_credentials: "Relay rejected credentials",
  authentication_failed: "Relay authentication failed",
  refresh_outcome_unknown: "Legacy refresh outcome unknown",
  refresh_outcome_pending: "Refresh outcome pending recovery",
  refresh_not_sent: "Refresh request not sent",
  offline: "Offline",
  dns_lookup_failed: "Relay DNS lookup failed",
  relay_token_timeout: "Relay token request timed out",
  relay_access_timeout: "Credential owner timed out",
  relay_access_disconnected: "Credential owner disconnected",
  relay_access_unavailable: "Credential owner unavailable",
  deadline_exceeded: "Operation timed out",
  temporarily_unavailable: "Temporarily unavailable",
  rate_limited: "Rate limited",
  quota_exhausted: "Relay quota exhausted",
  session_limit_exceeded: "Relay session limit",
  unknown: "Cause unavailable",
} as const;
const triggers = {
  connecting: "connect",
  renewal_timer: "renewal timer",
  renewal_scheduled: "renewal scheduled",
  session_expiry: "session expiry",
  renewal: "renewal",
  sign_in: "explicit sign-in",
} as const;
const stages = {
  credential_read: "Credential read",
  credential_write: "Durable credential write",
  refresh_started: "Refresh request started",
  recovery_started: "Recovery request started",
  enrollment_started: "Sign-in exchange started",
  exchange_succeeded: "Exchange succeeded",
  refresh_failed: "Exchange failed",
  retry_scheduled: "Retry scheduled",
  sign_in_required: "Sign-in required",
  sign_in_action_rendered: "Sign-in action rendered",
  authenticated: "Authenticated relay session",
} as const;

export type RelayIncidentEvent =
  | {
      phase: "trigger";
      trigger: keyof typeof triggers;
      scheduledAt?: number;
      sessionExpiresAt?: number;
    }
  | {
      phase: "credential_read";
      state: "ready" | "pending" | "missing" | "unavailable" | "lost";
    }
  | {
      phase: "credential_write";
      state: "ready" | "pending";
      outcome: "saved" | "failed";
    }
  | {
      phase: "refresh_failed" | "sign_in_required" | "retry_scheduled";
      reason: string;
    }
  | {
      phase:
        | "refresh_started"
        | "recovery_started"
        | "enrollment_started"
        | "exchange_succeeded"
        | "sign_in_action_rendered"
        | "authenticated";
    };

export type RelayIncidentContext = {
  attempt: string;
  configurationKey?: string;
  record(event: RelayIncidentEvent): void;
};

function member<T extends string>(
  value: unknown,
  choices: readonly T[]
): value is T {
  return (
    typeof value === "string" && choices.some((choice) => choice === value)
  );
}

function inMap<T extends object>(
  value: unknown,
  map: T
): value is Extract<keyof T, string> {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(map, value)
  );
}

export function isRelayIncidentReference(value: unknown): value is string {
  return typeof value === "string" && localReference.test(value);
}

function timestamp(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) &&
    typeof value === "number" &&
    value >= 0 &&
    value <= 8.64e15
  );
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseRelayIncidentEvent(
  value: unknown
): RelayIncidentEvent | undefined {
  const row = object(value);
  if (!row) return;
  const {
    phase,
    reason,
    trigger,
    state,
    outcome,
    scheduledAt,
    sessionExpiresAt,
  } = row;
  switch (phase) {
    case "trigger":
      if (!inMap(trigger, triggers)) return;
      return {
        phase,
        trigger,
        ...(timestamp(scheduledAt) ? { scheduledAt } : {}),
        ...(timestamp(sessionExpiresAt) ? { sessionExpiresAt } : {}),
      };
    case "credential_read":
      if (member(state, ["ready", "pending", "missing", "unavailable", "lost"]))
        return { phase, state };
      return;
    case "credential_write":
      if (
        member(state, ["ready", "pending"]) &&
        member(outcome, ["saved", "failed"])
      )
        return { phase, state, outcome };
      return;
    case "refresh_failed":
    case "sign_in_required":
    case "retry_scheduled":
      return { phase, reason: inMap(reason, reasons) ? reason : "unknown" };
    case "refresh_started":
    case "recovery_started":
    case "enrollment_started":
    case "exchange_succeeded":
    case "sign_in_action_rendered":
    case "authenticated":
      return { phase };
  }
}

type Row = { at: number; attempt?: string; event: RelayIncidentEvent };
type Incident = {
  onset: number;
  lead: Row[];
  prompt: Row;
  rendered?: Row;
  later: Row[];
  resolution?: Row;
};
type RelayHistory = {
  locator: string;
  reference: string;
  lead: Row[];
  incidents: Incident[];
};

export type RelayIncidentPersistence = {
  read(): Promise<unknown>;
  write(value: unknown): Promise<void>;
};

function parseRow(value: unknown): Row | undefined {
  const row = object(value);
  const event = parseRelayIncidentEvent(row?.event);
  if (event && timestamp(row?.at))
    return {
      at: row.at,
      attempt: isRelayIncidentReference(row.attempt) ? row.attempt : undefined,
      event,
    };
}

function rows(value: unknown, count: number): Row[] {
  return Array.isArray(value)
    ? value.slice(-count).flatMap((item) => parseRow(item) ?? [])
    : [];
}

function parseHistory(
  value: unknown,
  cutoff: number
): RelayHistory | undefined {
  const raw = object(value);
  if (
    !raw ||
    typeof raw.locator !== "string" ||
    !locatorPattern.test(raw.locator) ||
    !isRelayIncidentReference(raw.reference)
  )
    return;
  const incidents = Array.isArray(raw.incidents)
    ? raw.incidents.slice(-3).flatMap((item): Incident[] => {
        const record = object(item);
        if (!record || !timestamp(record.onset) || record.onset <= cutoff)
          return [];
        const prompt = parseRow(record.prompt);
        if (prompt?.event.phase !== "sign_in_required") return [];
        const rendered = parseRow(record.rendered);
        const resolution = parseRow(record.resolution);
        return [
          {
            onset: record.onset,
            prompt,
            lead: rows(record.lead, LEAD_ROWS),
            rendered:
              rendered?.event.phase === "sign_in_action_rendered"
                ? rendered
                : undefined,
            later: rows(record.later, LATER_ROWS),
            resolution:
              resolution?.event.phase === "authenticated"
                ? resolution
                : undefined,
          },
        ];
      })
    : [];
  return {
    locator: raw.locator,
    reference: raw.reference,
    lead: rows(raw.lead, LEAD_ROWS).filter((row) => row.at > cutoff),
    incidents,
  };
}

function append(history: RelayHistory, row: Row): boolean {
  const latest = history.incidents.at(-1);
  const active = latest && !latest.resolution ? latest : undefined;
  switch (row.event.phase) {
    case "sign_in_required":
      if (!active) {
        history.incidents = [
          ...history.incidents.slice(-2),
          {
            onset: row.at,
            lead: history.lead,
            prompt: row,
            later: [],
          },
        ];
        history.lead = [];
        return true;
      }
      return false;
    case "sign_in_action_rendered":
      if (!active || active.rendered) return false;
      active.rendered = row;
      return true;
    case "authenticated":
      if (!active && !history.lead.length) return false;
      if (active) active.resolution = row;
      history.lead = [];
      return true;
    default:
      if (active) active.later = [...active.later.slice(1 - LATER_ROWS), row];
      else history.lead = [...history.lead.slice(1 - LEAD_ROWS), row];
      return true;
  }
}

function format(row: Row): string {
  const { event } = row;
  let label: string;
  switch (event.phase) {
    case "trigger":
      label = "Trigger: " + triggers[event.trigger];
      if (event.scheduledAt !== undefined)
        label += ", scheduled " + new Date(event.scheduledAt).toISOString();
      if (event.sessionExpiresAt !== undefined)
        label +=
          ", session expiry " + new Date(event.sessionExpiresAt).toISOString();
      break;
    case "credential_read":
      label = stages[event.phase] + ": " + event.state;
      break;
    case "credential_write":
      label = stages[event.phase] + ": " + event.state + ", " + event.outcome;
      break;
    case "sign_in_required":
    case "refresh_failed":
    case "retry_scheduled":
      label =
        stages[event.phase] +
        ": " +
        (inMap(event.reason, reasons)
          ? reasons[event.reason]
          : reasons.unknown);
      break;
    default:
      label = stages[event.phase];
  }
  return (
    new Date(row.at).toISOString() +
    (row.attempt ? " [attempt " + row.attempt + "] " : " ") +
    label
  );
}

type Scope = { key: string; pending: Row[]; history?: RelayHistory };
export function createRelaySignInIncidents(
  persistence: RelayIncidentPersistence,
  now = Date.now
) {
  let scopes = new Map<string, Scope>();
  let salt: string | undefined;
  const previous = new Map<string, RelayHistory>();
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let configured = false;
  let changed = false;
  let unavailable = false;

  function schedule() {
    if (running || timer) return;
    timer = setTimeout(() => {
      void flush();
    }, 30);
  }

  async function write() {
    try {
      if (!salt) {
        const raw = object(await persistence.read());
        if (isRelayIncidentReference(raw?.salt)) {
          salt = raw.salt;
          if (Array.isArray(raw.relays)) {
            const cutoff = now() - MAX_AGE_MS;
            for (const value of raw.relays) {
              const history = parseHistory(value, cutoff);
              if (history) previous.set(history.locator, history);
            }
          }
        } else salt = globalThis.crypto.randomUUID();
      }
      const cutoff = now() - MAX_AGE_MS;
      const expired = [...scopes.values()].some(
        ({ history }) =>
          history?.incidents.some(({ onset }) => onset <= cutoff) ||
          history?.lead.some(({ at }) => at <= cutoff)
      );
      if (!changed && !expired) return;
      changed = false;
      const selected = scopes;
      const key = await globalThis.crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(salt),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const relays: RelayHistory[] = [];
      for (const [url, scope] of selected) {
        if (!scope.history) {
          const digest = await globalThis.crypto.subtle.sign(
            "HMAC",
            key,
            new TextEncoder().encode(JSON.stringify([scope.key, url]))
          );
          const locator = Array.from(new Uint8Array(digest), (byte) =>
            byte.toString(16).padStart(2, "0")
          ).join("");
          scope.history = previous.get(locator) ?? {
            locator,
            reference: globalThis.crypto.randomUUID(),
            lead: [],
            incidents: [],
          };
        }
        const history = scope.history;
        history.incidents = history.incidents.filter(
          (incident) => incident.onset > cutoff
        );
        history.lead = history.lead.filter((row) => row.at > cutoff);
        for (const row of scope.pending.splice(0)) append(history, row);
        relays.push(history);
      }
      if (selected !== scopes) {
        changed = true;
        return;
      }
      previous.clear();
      await persistence.write({ salt, relays });
      unavailable = false;
    } catch {
      changed = true;
      unavailable = true;
    }
  }

  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    let first = Infinity;
    for (const { history } of scopes.values()) {
      if (!history) continue;
      for (const { onset } of history.incidents) first = Math.min(first, onset);
      for (const { at } of history.lead) first = Math.min(first, at);
    }
    if (!Number.isFinite(first)) return;
    expiryTimer = setTimeout(
      () => {
        void flush();
      },
      Math.max(1, Math.min(MAX_TIMER_MS, first + MAX_AGE_MS - now()))
    );
    if (typeof expiryTimer === "object") expiryTimer.unref?.();
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    return (running ??= write().finally(() => {
      running = undefined;
      scheduleExpiry();
      if (changed && !unavailable) schedule();
    }));
  }

  async function exportSectionWithCount() {
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const collected = await Promise.race([
      flush().then(async () => {
        if (changed && !unavailable) await flush();
        return true;
      }),
      new Promise<false>((resolve) => {
        deadline = setTimeout(() => resolve(false), IO_WAIT_MS);
      }),
    ]).finally(() => clearTimeout(deadline));
    const lines = [
      "Relay sign-in incidents (latest three per relay, up to 30 days)",
    ];
    if (!collected || unavailable)
      lines.push("Incident storage unavailable or incomplete.");
    const cutoff = now() - MAX_AGE_MS;
    let incidentRelayCount = 0;
    for (const scope of scopes.values()) {
      if (!scope.history) continue;
      const incidents = scope.history.incidents.filter(
        (incident) => incident.onset > cutoff
      );
      if (!incidents.length) continue;
      incidentRelayCount++;
      for (const incident of incidents) {
        lines.push(
          "Relay " +
            scope.history.reference +
            (incident.resolution
              ? " — recovered"
              : " — awaiting sign-in or recovery")
        );
        lines.push(...incident.lead.map(format), format(incident.prompt));
        const later = [
          ...incident.later,
          ...(incident.rendered ? [incident.rendered] : []),
          ...(incident.resolution ? [incident.resolution] : []),
        ];
        lines.push(
          ...later.sort((left, right) => left.at - right.at).map(format)
        );
      }
    }
    if (lines.length === 1) lines.push("No retained sign-in incidents.");
    return { text: lines.join("\n"), incidentRelayCount };
  }

  return {
    flush,
    setConfigurations(configurations: readonly RelayConfiguration[]) {
      const next = new Map<string, Scope>();
      for (const configuration of configurations) {
        if (configuration.kind !== "managed") continue;
        const old = scopes.get(configuration.discoveryUrl);
        next.set(
          configuration.discoveryUrl,
          old?.key === configuration.key
            ? old
            : { key: configuration.key, pending: [] }
        );
      }
      if (
        configured &&
        scopes.size === next.size &&
        [...next].every(([url, scope]) => scopes.get(url) === scope)
      )
        return;
      configured = true;
      scopes = next;
      changed = true;
      schedule();
    },
    record(url: string, attempt: string | undefined, raw: unknown) {
      const scope = scopes.get(url);
      const event = parseRelayIncidentEvent(raw);
      if (!scope || !event) return;
      const row = {
        at: now(),
        attempt: isRelayIncidentReference(attempt) ? attempt : undefined,
        event,
      };
      if (scope.history) {
        if (!append(scope.history, row)) return;
      } else {
        scope.pending.push(row);
        // Preserve the first prompt while a cold-start storage read is pending.
        if (scope.pending.length > LEAD_ROWS + LATER_ROWS + 2) {
          const prompt = scope.pending.findIndex(
            (item) => item.event.phase === "sign_in_required"
          );
          scope.pending.splice(
            prompt >= 0 && prompt <= LEAD_ROWS ? prompt + 1 : 0,
            1
          );
        }
      }
      changed = true;
      if (event.phase === "sign_in_required" || event.phase === "authenticated")
        void flush();
      else schedule();
    },
    exportSection: async () => (await exportSectionWithCount()).text,
    exportSectionWithCount,
  };
}

export type RelaySignInIncidents = ReturnType<
  typeof createRelaySignInIncidents
>;

export async function composeRelaySignInReport(
  report: string,
  incidents?: RelaySignInIncidents
): Promise<{ text: string; incidentRelayCount: number }> {
  if (!incidents) return { text: report, incidentRelayCount: 0 };
  const section = await incidents.exportSectionWithCount();
  return {
    text: report + "\n" + section.text + "\n",
    incidentRelayCount: section.incidentRelayCount,
  };
}
