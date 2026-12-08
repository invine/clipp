import {
  decideAtomicHistoryMutation,
  type HistoryStorageBackend,
} from "../../../packages/core/history/types";

type Entry = [string, unknown];

export type ServicePeerHistoryPort = {
  get(options: { key: string }): Promise<{ value: unknown }>;
  scan(options: { after: string | null }): Promise<{
    entries: Entry[];
    next: string | null;
  }>;
  apply(options: {
    writes: Entry[];
    deletes: string[];
    clear?: boolean;
  }): Promise<unknown>;
  reset?(): Promise<unknown>;
  verifyEmpty?(): Promise<unknown>;
};

type LegacyHistory = {
  getEntries(): Promise<Entry[]>;
  clearIdentityResetData(): Promise<void>;
  verifyIdentityResetDataCleared(): Promise<void>;
  identityRotation?: HistoryStorageBackend["identityRotation"];
};

const MIGRATED = "meta:imported-indexeddb-v1";
const GENERATION = "meta:active-generation";
const INITIAL_GENERATION = "initial";

type Checkpoint = {
  kind: "android-native-history-generation";
  previous: string;
  replacement: string;
};

function readCheckpoint(value: unknown): Checkpoint {
  if (!value || typeof value !== "object")
    throw new Error("invalid_history_rotation_checkpoint");
  const candidate = value as Partial<Checkpoint>;
  if (
    candidate.kind !== "android-native-history-generation" ||
    typeof candidate.previous !== "string" ||
    typeof candidate.replacement !== "string" ||
    !/^[A-Za-z0-9_-]+$/.test(candidate.previous) ||
    !/^rotation-[A-Za-z0-9_-]+$/.test(candidate.replacement)
  )
    throw new Error("invalid_history_rotation_checkpoint");
  return candidate as Checkpoint;
}

/** Both runtime owners use the same durable native rows. The caller fences ownership changes. */
export function createServicePeerHistory(
  port: ServicePeerHistoryPort,
  legacy?: LegacyHistory
) {
  let tail: Promise<void> = Promise.resolve();

  function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const current = tail.then(operation);
    tail = current.then(
      () => undefined,
      () => undefined
    );
    return current;
  }

  const prefix = (generation: string) => `generation:${generation}:`;
  const physical = (generation: string, key: string) =>
    prefix(generation) + key;

  async function generation(): Promise<string> {
    const { value } = await port.get({ key: GENERATION });
    if (value === null) return INITIAL_GENERATION;
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value))
      throw new Error("invalid_service_history_generation");
    return value;
  }

  async function rows(selected: string): Promise<Map<string, unknown>> {
    const selectedPrefix = prefix(selected);
    const values = new Map<string, unknown>();
    let after: string | null = selectedPrefix;
    do {
      const page: Awaited<ReturnType<ServicePeerHistoryPort["scan"]>> =
        await port.scan({ after });
      for (const [key, value] of page.entries) {
        if (!key.startsWith(selectedPrefix)) return values;
        values.set(key.slice(selectedPrefix.length), value);
      }
      if (page.next !== null && (!page.entries.length || page.next <= after))
        throw new Error("invalid_service_history_cursor");
      after = page.next;
    } while (after !== null);
    return values;
  }

  async function deleteGeneration(value: string): Promise<void> {
    const keys = [...(await rows(value)).keys()];
    for (let offset = 0; offset < keys.length; offset += 128)
      await port.apply({
        writes: [],
        deletes: keys
          .slice(offset, offset + 128)
          .map((key) => physical(value, key)),
      });
  }

  const migrationComplete = async () =>
    (await port.get({ key: MIGRATED })).value === true;
  const legacyCheckpoint = (value: unknown) =>
    value !== null &&
    typeof value === "object" &&
    "kind" in value &&
    value.kind === "indexeddb-history-generation";

  const backend: HistoryStorageBackend & {
    initialize(): Promise<void>;
    clearIdentityResetData(): Promise<void>;
    verifyIdentityResetDataCleared(): Promise<void>;
    identityRotation: NonNullable<HistoryStorageBackend["identityRotation"]>;
  } = {
    initialize: () =>
      serialized(async () => {
        if (await migrationComplete()) return;
        if (!legacy) throw new Error("service_history_not_migrated");
        // Read the entire former authority before touching a prior incomplete
        // import. A failure leaves the legacy history available for retry.
        const entries = await legacy.getEntries();
        await port.apply({ clear: true, writes: [], deletes: [] });
        let writes: Entry[] = [];
        let size = 0;
        for (const [key, value] of entries) {
          const row: Entry = [physical(INITIAL_GENERATION, key), value];
          const bytes = new TextEncoder().encode(JSON.stringify(row)).length;
          if (writes.length && size + bytes > 256 * 1024) {
            await port.apply({ writes, deletes: [] });
            writes = [];
            size = 0;
          }
          writes.push(row);
          size += bytes;
        }
        if (writes.length) await port.apply({ writes, deletes: [] });
        await port.apply({ writes: [[MIGRATED, true]], deletes: [] });
      }),
    set: (key, value) =>
      serialized(async () => {
        await port.apply({
          writes: [[physical(await generation(), key), value]],
          deletes: [],
        });
      }),
    get: (key) =>
      serialized(
        async () =>
          (await port.get({ key: physical(await generation(), key) })).value
      ),
    getAll: () =>
      serialized(async () => [...(await rows(await generation())).values()]),
    remove: (key) =>
      serialized(async () => {
        await port.apply({
          writes: [],
          deletes: [physical(await generation(), key)],
        });
      }),
    clearAll: () =>
      serialized(async () => {
        const old = await generation();
        const replacement = `rotation-${globalThis.crypto.randomUUID()}`;
        await port.apply({ writes: [[GENERATION, replacement]], deletes: [] });
        await deleteGeneration(old);
      }),
    applyHistoryMutation: (input) =>
      serialized(async () => {
        const current = await generation();
        const { writes, deletes, result } = decideAtomicHistoryMutation(
          await rows(current),
          input
        );
        if (writes.size || deletes.size)
          await port.apply({
            writes: [...writes].map(([key, value]) => [
              physical(current, key),
              value,
            ]),
            deletes: [...deletes].map((key) => physical(current, key)),
          });
        return result;
      }),
    clearIdentityResetData: () =>
      serialized(async () => {
        if (!legacy || !port.reset)
          throw new Error("service_history_reset_unavailable");
        await legacy.clearIdentityResetData();
        await port.reset();
      }),
    verifyIdentityResetDataCleared: () =>
      serialized(async () => {
        if (!legacy || !port.verifyEmpty)
          throw new Error("service_history_reset_unavailable");
        await legacy.verifyIdentityResetDataCleared();
        await port.verifyEmpty();
      }),
    identityRotation: {
      prepare: (backupId) =>
        serialized(async () => {
          if (legacy?.identityRotation && !(await migrationComplete()))
            return legacy.identityRotation.prepare(backupId);
          return readCheckpoint({
            kind: "android-native-history-generation",
            previous: await generation(),
            replacement: `rotation-${backupId}`,
          });
        }),
      commit: (value) =>
        serialized(async () => {
          if (legacy?.identityRotation && legacyCheckpoint(value))
            return legacy.identityRotation.commit(value);
          const { replacement } = readCheckpoint(value);
          await port.apply({
            writes: [[GENERATION, replacement]],
            deletes: [],
          });
        }),
      rollback: (value) =>
        serialized(async () => {
          if (legacy?.identityRotation && legacyCheckpoint(value))
            return legacy.identityRotation.rollback(value);
          const { previous, replacement } = readCheckpoint(value);
          await port.apply({ writes: [[GENERATION, previous]], deletes: [] });
          await deleteGeneration(replacement);
        }),
      finalize: (value) =>
        serialized(async () => {
          if (legacy?.identityRotation && legacyCheckpoint(value))
            return legacy.identityRotation.finalize(value);
          await deleteGeneration(readCheckpoint(value).previous);
        }),
    },
  };

  return backend;
}
