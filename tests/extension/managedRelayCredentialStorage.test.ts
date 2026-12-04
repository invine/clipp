import { IDBFactory } from "fake-indexeddb";
import { protectChromeRelayCredentials } from "../../apps/extension/src/managedRelayCredentialStorage";
import { prepareLoginGrantExchange } from "../../packages/core/network/loginGrantRecovery";

test("only the Chrome profile that saved a grant can open its protected record", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const useProfile = () =>
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      value: new IDBFactory(),
    });
  useProfile();
  try {
    const records = new Map<string, unknown>();
    const storage = {
      restrict: async () => {},
      read: async (key: string) => records.get(key),
      write: async (key: string, value: unknown) => {
        records.set(key, value);
      },
      remove: async (key: string) => {
        records.delete(key);
      },
    };
    const grant = {
      version: 1,
      kind: "pending",
      exchange: await prepareLoginGrantExchange({
        kind: "refresh",
        refreshToken: "stored-refresh",
      }),
    };
    await protectChromeRelayCredentials(storage).write("grant", grant);
    expect(JSON.stringify(records.get("grant"))).not.toContain(
      "stored-refresh"
    );
    expect(JSON.stringify(records.get("grant"))).not.toContain(
      grant.exchange.recoverySecret
    );
    await expect(
      protectChromeRelayCredentials(storage).read("grant")
    ).resolves.toEqual(grant);

    records.set("different-grant", records.get("grant"));
    await expect(
      protectChromeRelayCredentials(storage).read("different-grant")
    ).resolves.toBeNull();

    useProfile();
    await expect(
      protectChromeRelayCredentials(storage).read("grant")
    ).resolves.toBeNull();
  } finally {
    if (original) Object.defineProperty(globalThis, "indexedDB", original);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  }
});
