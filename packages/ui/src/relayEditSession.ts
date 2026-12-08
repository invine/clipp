import type { RelayConfiguration } from "../../core/network/managedRelays";
import type {
  RelayFields,
  RelayMutation,
  RelayMutationResult,
} from "../../core/network/relayMutations";
/** A retained edit keeps its identity when an Add adopts its saved key. */
export type RelayEditHandle = { resume(): string | null };
export type RelayDraft = {
  key: string;
  active: boolean;
  raw: {
    name: string;
    kind: "managed" | "explicit";
    endpoint: string;
    peerId: string;
  };
  dirty: RelayField[];
  pending: boolean;
  error: string | null;
  unavailable: boolean;
  recoveryRequired: boolean;
};
type RelayField = keyof RelayDraft["raw"];
type FieldVersions = Partial<Record<RelayField, number>>;

function rawFields(config?: RelayConfiguration): RelayDraft["raw"] {
  return {
    name: config?.name ?? "",
    kind: config?.kind ?? "managed",
    endpoint:
      config?.kind === "managed"
        ? config.discoveryUrl
        : (config?.addresses.join("\n") ?? ""),
    peerId: config?.kind === "explicit" ? config.peerId : "",
  };
}
export function relayMutationMessage(result: RelayMutationResult): string {
  if (result.status === "applied") return "Relay configuration applied.";
  if (result.credentialsRemoved.length)
    return `Local credentials were removed, but the relay change was not completed. The current configuration may need Log in again. ${result.error ?? ""}`;
  if (result.configurationApplied)
    return `The relay configuration was saved, but resource setup or state refresh was not confirmed. Check its current status. ${result.error ?? ""}`;
  return `The relay change was not confirmed. Your edit is retained. ${result.error ?? "Check the current configuration before saving again."}`;
}
export function createRelayEditSession() {
  type Draft = {
    state: RelayDraft;
    version: number;
    fieldVersions: FieldVersions;
    fromAdd: boolean;
    newKey?: string;
    recoveryFields?: FieldVersions;
    consolidatedInto?: Draft;
  };
  const drafts = new Map<string, Draft>();
  let state: RelayDraft | null = null;
  const listeners = new Set<() => void>();
  let errors: readonly { key: string; error: string }[] = [];
  function notify() {
    const next = [...drafts.values()].flatMap((draft) =>
      draft.state.error
        ? [{ key: draft.state.key, error: draft.state.error }]
        : []
    );
    if (
      next.length !== errors.length ||
      next.some(
        (value, index) =>
          value.key !== errors[index].key || value.error !== errors[index].error
      )
    )
      errors = next;
    listeners.forEach((listener) => listener());
  }
  const publish = (next: RelayDraft | null) => {
    state = next;
    notify();
  };
  function update(draft: Draft, next: RelayDraft) {
    draft.state = next;
    if (state?.key === next.key) state = next;
    notify();
  }
  function fieldsChangedSince(draft: Draft, submitted?: FieldVersions) {
    return draft.state.dirty.filter(
      (field) => draft.fieldVersions[field] !== submitted?.[field]
    );
  }
  function adoptKey(draft: Draft, key: string, remaining: RelayField[]) {
    const previous = draft.state.key;
    const selected = state?.key === previous;
    const newer = drafts.get(key);
    drafts.delete(previous);
    if (newer) {
      draft.consolidatedInto = newer;
      const raw = { ...newer.state.raw };
      const dirty = [...newer.state.dirty];
      // Keep a newer editor's connection details together. A type change,
      // endpoint or Peer ID can invalidate the other connection fields.
      const keepConnection =
        newer.fieldVersions.kind !== undefined ||
        newer.fieldVersions.endpoint !== undefined ||
        newer.fieldVersions.peerId !== undefined ||
        (raw.kind !== draft.state.raw.kind && !remaining.includes("kind"));
      if (!keepConnection && remaining.includes("kind")) {
        raw.endpoint = draft.state.raw.endpoint;
        raw.peerId = draft.state.raw.peerId;
      }
      let transferred = false;
      for (const field of remaining) {
        if (
          field === "name"
            ? newer.fieldVersions.name !== undefined
            : keepConnection
        )
          continue;
        Object.assign(raw, { [field]: draft.state.raw[field] });
        if (!dirty.includes(field)) dirty.push(field);
        newer.fieldVersions[field] = ++newer.version;
        transferred = true;
      }
      if (transferred || (selected && draft.state.active)) newer.fromAdd = true;
      if (selected) state = newer.state;
      update(newer, {
        ...newer.state,
        active: newer.state.active || (selected && draft.state.active),
        raw,
        dirty,
      });
      return false;
    }
    drafts.set(key, draft);
    draft.state = { ...draft.state, key };
    if (selected) state = draft.state;
    return true;
  }
  function resumeDraft(retained: Draft): string | null {
    const draft = retained.consolidatedInto ?? retained;
    if (drafts.get(draft.state.key) !== draft) return null;
    draft.state = { ...draft.state, active: true };
    publish(draft.state);
    return draft.state.key;
  }
  function reconcileDraft(draft: Draft, configs: RelayConfiguration[]) {
    if (draft.state.key === "new") return;
    const config = configs.find((config) => config.key === draft.state.key);
    if (!config) {
      update(draft, {
        ...draft.state,
        unavailable: true,
        error:
          "This relay was removed. Close to return to the relay list; Save cannot recreate it.",
      });
      return;
    }
    const raw = rawFields(config);
    for (const field of Object.keys(raw) as (keyof typeof raw)[])
      if (draft.state.dirty.includes(field))
        Object.assign(raw, { [field]: draft.state.raw[field] });
    update(draft, { ...draft.state, raw });
  }
  function getAddKey() {
    if (!drafts.has("new")) {
      for (const draft of drafts.values()) {
        if (draft.fromAdd && !draft.state.active) return draft.state.key;
      }
    }
    return "new";
  }
  return {
    getAddKey,
    hasWork: () =>
      [...drafts.values()].some(
        (draft) =>
          draft.state.pending ||
          draft.state.error ||
          draft.state.dirty.length ||
          draft.state.recoveryRequired
      ),
    getSnapshot: () => state,
    /** Follow key adoption or consolidation without resuming a replacement draft. */
    retain(key: string): RelayEditHandle | null {
      const draft = drafts.get(key);
      return draft ? { resume: () => resumeDraft(draft) } : null;
    },
    getErrors: () => errors,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    begin(config?: RelayConfiguration) {
      const key = config?.key ?? "new";
      let draft = drafts.get(key);
      if (!draft) {
        draft = {
          version: 0,
          fieldVersions: {},
          fromAdd: !config,
          state: {
            key,
            active: true,
            raw: rawFields(config),
            dirty: [],
            pending: false,
            error: null,
            unavailable: false,
            recoveryRequired: false,
          },
        };
        drafts.set(key, draft);
      }
      draft.state = { ...draft.state, active: true };
      publish(draft.state);
    },
    change(field: RelayField, value: string) {
      const draft = state ? drafts.get(state.key) : null;
      if (!draft) return;
      draft.version++;
      draft.fieldVersions[field] = draft.version;
      update(draft, {
        ...draft.state,
        raw: { ...draft.state.raw, [field]: value },
        dirty: [...new Set([...draft.state.dirty, field])],
        error: draft.state.recoveryRequired ? draft.state.error : null,
      });
    },
    dismiss() {
      const draft = state ? drafts.get(state.key) : null;
      if (draft) update(draft, { ...draft.state, active: false });
    },
    discard() {
      if (state) drafts.delete(state.key);
      publish(null);
    },
    clear() {
      drafts.clear();
      publish(null);
    },
    reconcile(configs: RelayConfiguration[]) {
      for (const draft of drafts.values()) reconcileDraft(draft, configs);
    },
    async refresh(action: () => Promise<RelayConfiguration[]>) {
      const draft = state ? drafts.get(state.key) : null;
      if (!draft || draft.state.pending) return;
      update(draft, { ...draft.state, pending: true });
      try {
        const configurations = await action();
        if (drafts.get(draft.state.key) !== draft) return;
        let message =
          "Current relay configuration refreshed. Review its current status before saving again.";
        if (draft.state.key === "new" && draft.newKey) {
          if (configurations.some((config) => config.key === draft.newKey)) {
            const remaining = fieldsChangedSince(draft, draft.recoveryFields);
            if (!adoptKey(draft, draft.newKey, remaining)) return;
            draft.state = { ...draft.state, dirty: remaining };
            message =
              "Your relay was found. Review its current configuration before saving changes.";
          } else {
            message =
              "No saved relay was found. Review your draft before trying Save again.";
          }
        }
        delete draft.recoveryFields;
        reconcileDraft(draft, configurations);
        update(draft, {
          ...draft.state,
          pending: false,
          recoveryRequired: false,
          error: draft.state.unavailable ? draft.state.error : message,
        });
      } catch {
        if (drafts.get(draft.state.key) === draft)
          update(draft, {
            ...draft.state,
            pending: false,
            recoveryRequired: true,
            error:
              "The relay configuration could not be refreshed. Your draft is retained; refresh before saving again.",
          });
      }
    },
    async save(
      action: (mutation: RelayMutation) => Promise<RelayMutationResult>,
      presentation?: "add"
    ) {
      const draft = state ? drafts.get(state.key) : null;
      if (
        !draft ||
        draft.state.pending ||
        draft.state.unavailable ||
        draft.state.recoveryRequired
      )
        return;
      const { key, raw, dirty } = draft.state;
      const version = draft.version;
      const submittedVersions = { ...draft.fieldVersions };
      const newKey =
        key === "new"
          ? (draft.newKey ??=
              globalThis.crypto?.randomUUID?.() ?? `relay-${Date.now()}`)
          : key;
      const config: RelayConfiguration =
        raw.kind === "managed"
          ? {
              key: newKey,
              name: raw.name.trim(),
              kind: raw.kind,
              discoveryUrl: raw.endpoint.trim(),
            }
          : {
              key: newKey,
              name: raw.name.trim(),
              kind: raw.kind,
              peerId: raw.peerId.trim(),
              addresses: raw.endpoint
                .split(/\r?\n/)
                .map((value) => value.trim())
                .filter(Boolean),
            };
      const fields: RelayFields = {};
      if (dirty.includes("name")) fields.name = config.name;
      if (dirty.includes("kind")) {
        fields.kind = config.kind;
        Object.assign(
          fields,
          config.kind === "managed"
            ? { discoveryUrl: config.discoveryUrl }
            : { peerId: config.peerId, addresses: config.addresses }
        );
      } else {
        if (dirty.includes("endpoint"))
          Object.assign(
            fields,
            raw.kind === "managed"
              ? { discoveryUrl: raw.endpoint.trim() }
              : {
                  addresses: raw.endpoint
                    .split(/\r?\n/)
                    .map((value) => value.trim())
                    .filter(Boolean),
                }
          );
        if (dirty.includes("peerId") && config.kind === "explicit")
          fields.peerId = config.peerId;
      }
      update(draft, { ...draft.state, pending: true, error: null });
      let result: RelayMutationResult;
      try {
        result = await action(
          key === "new"
            ? { type: "add", configuration: config }
            : { type: "edit", key, fields }
        );
      } catch {
        result = {
          status: "unconfirmed",
          configurations: [],
          configurationApplied: false,
          credentialsRemoved: [],
          error: "Outcome unconfirmed; check the relay list before retrying.",
        };
      }
      if (
        !result ||
        !["applied", "rejected", "partial", "unconfirmed"].includes(
          result.status
        ) ||
        typeof result.configurationApplied !== "boolean" ||
        !Array.isArray(result.credentialsRemoved) ||
        !Array.isArray(result.configurations)
      )
        result = {
          status: "unconfirmed",
          configurations: [],
          configurationApplied: false,
          credentialsRemoved: [],
          error: "Outcome unconfirmed; check the relay list before retrying.",
        };
      if (drafts.get(key) !== draft) return;
      if (result.configurationApplied) {
        const remaining = fieldsChangedSince(draft, submittedVersions);
        if (key === "new" && !adoptKey(draft, newKey, remaining)) return;
        if (result.status === "applied" && draft.version === version) {
          drafts.delete(draft.state.key);
          if (state?.key === draft.state.key) publish(null);
          else notify();
        } else {
          update(draft, {
            ...draft.state,
            pending: false,
            recoveryRequired: false,
            dirty: remaining,
            error:
              result.status === "applied" ? null : relayMutationMessage(result),
          });
          // This operation may have started before another relay draft existed.
          reconcileDraft(draft, result.configurations);
        }
      } else {
        if (key === "new" && result.status === "unconfirmed")
          draft.recoveryFields = submittedVersions;
        update(draft, {
          ...draft.state,
          pending: false,
          recoveryRequired: result.status === "unconfirmed",
          error:
            presentation === "add" &&
            result.status === "rejected" &&
            !result.credentialsRemoved.length
              ? `Could not save this relay. Review your details and try again.${result.error ? ` ${result.error}` : ""}`
              : relayMutationMessage(result),
        });
      }
    },
  };
}
