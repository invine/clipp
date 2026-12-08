import {
  createServicePeerHistory,
  type ServicePeerHistoryPort,
} from "../../apps/android/src/servicePeerHistory";
import { historySuppressionKey } from "../../packages/core/history/types";

function persistentPort(): ServicePeerHistoryPort {
  const values = new Map<string, unknown>();
  return {
    async get({ key }) {
      return { value: values.get(key) ?? null };
    },
    async scan({ after }) {
      const key = [...values.keys()]
        .sort()
        .find((key) => after === null || key > after);
      return key === undefined
        ? { entries: [], next: null }
        : { entries: [[key, values.get(key)]], next: key };
    },
    async apply({ writes, deletes, clear }) {
      if (clear) values.clear();
      for (const key of deletes) values.delete(key);
      for (const [key, value] of writes) values.set(key, value);
      return null;
    },
  };
}

test("the worker opens the same history and suppression records after a foreground migration", async () => {
  const port = persistentPort();
  const suppression = { clipId: "already-removed", suppressedUntil: 1234 };
  const legacy = {
    getEntries: jest.fn(
      async () =>
        [[historySuppressionKey(suppression.clipId), suppression]] as [
          string,
          unknown,
        ][]
    ),
    clearIdentityResetData: async () => undefined,
    verifyIdentityResetDataCleared: async () => undefined,
  };
  const foreground = createServicePeerHistory(port, legacy);
  await foreground.initialize();
  const worker = createServicePeerHistory(port);
  await worker.initialize();
  await expect(
    worker.get(historySuppressionKey(suppression.clipId))
  ).resolves.toEqual(suppression);
  await worker.set("new-record", { liveHandled: true });
  await expect(foreground.get("new-record")).resolves.toEqual({
    liveHandled: true,
  });
  await foreground.initialize();
  expect(legacy.getEntries).toHaveBeenCalledTimes(1);
});

test("the worker cannot open an unmigrated history and rotation leaves the previous generation recoverable", async () => {
  const port = persistentPort();
  const history = createServicePeerHistory(port);
  await expect(history.initialize()).rejects.toThrow(
    "service_history_not_migrated"
  );
  await createServicePeerHistory(port, {
    getEntries: async () => [["kept", "legacy"]],
    clearIdentityResetData: async () => undefined,
    verifyIdentityResetDataCleared: async () => undefined,
  }).initialize();
  const checkpoint = await history.identityRotation.prepare("event-1");
  await history.identityRotation.commit(checkpoint);
  await expect(history.getAll()).resolves.toEqual([]);
  await history.set("discarded", "replacement");
  await history.identityRotation.rollback(checkpoint);
  await expect(history.getAll()).resolves.toEqual(["legacy"]);
  await expect(history.get("discarded")).resolves.toBeNull();
});
