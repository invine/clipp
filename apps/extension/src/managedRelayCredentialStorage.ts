import { parseLoginGrantRecoveryState } from "../../../packages/core/network/loginGrantRecovery";
import type { CredentialStorage } from "./managedRelayCredentials";

const databaseName = "clipp-managed-relay-credentials";
const keyStore = "keys";
const storageKey = "local-record-key";

function openDeviceKeyDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(keyStore);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function loadDeviceKey(create: boolean): Promise<CryptoKey | undefined> {
  const candidate = create
    ? await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ])
    : undefined;
  const db = await openDeviceKeyDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(keyStore, create ? "readwrite" : "readonly", {
        durability: "strict",
      });
      const store = tx.objectStore(keyStore);
      const request = store.get(storageKey);
      let key: CryptoKey | undefined;
      request.onsuccess = () => {
        key = request.result ?? candidate;
        if (!request.result && candidate) store.add(candidate, storageKey);
      };
      tx.oncomplete = () => resolve(key);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function sealedRecord(value: unknown): value is { sealedRecovery: number[] } {
  return (
    !!value &&
    typeof value === "object" &&
    "sealedRecovery" in value &&
    Array.isArray(value.sealedRecovery) &&
    value.sealedRecovery.length >= 28 &&
    value.sealedRecovery.length <= 65_536 &&
    value.sealedRecovery.every(
      (byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255
    )
  );
}

/** Keep the protected grant usable only in the Chrome profile that stored it. */
export function protectChromeRelayCredentials(
  storage: CredentialStorage
): CredentialStorage {
  let localKey: CryptoKey | undefined;
  return {
    restrict: () => storage.restrict(),
    remove: (key) => storage.remove(key),
    async read(key) {
      const value = await storage.read(key);
      if (!sealedRecord(value)) return value;
      localKey ??= await loadDeviceKey(false);
      if (!localKey) return null;
      const sealed = Uint8Array.from(value.sealedRecovery);
      try {
        const clear = await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: sealed.subarray(0, 12),
            additionalData: new TextEncoder().encode(key),
          },
          localKey,
          sealed.subarray(12)
        );
        return JSON.parse(new TextDecoder().decode(clear));
      } catch {
        return null;
      }
    },
    async write(key, value) {
      if (!parseLoginGrantRecoveryState(value))
        return storage.write(key, value);
      localKey ??= await loadDeviceKey(true);
      if (!localKey) throw new Error("relay_credential_key_unavailable");
      const nonce = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt(
        {
          name: "AES-GCM",
          iv: nonce,
          additionalData: new TextEncoder().encode(key),
        },
        localKey,
        new TextEncoder().encode(JSON.stringify(value))
      );
      const sealed = new Uint8Array(nonce.length + ciphertext.byteLength);
      sealed.set(nonce);
      sealed.set(new Uint8Array(ciphertext), nonce.length);
      await storage.write(key, { sealedRecovery: Array.from(sealed) });
    },
  };
}
