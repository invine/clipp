import {
  createTroubleshootingLogStore,
  type TroubleshootingEvent,
  type TroubleshootingLogPersistence,
} from "../../../packages/core/runtime/troubleshootingLogs.js";

export const SERVICE_PEER_LOG_BYTES = 256 * 1024;
const FLUSH_WAIT_MS = 1_500;

export function createServicePeerLogStore(
  version: string,
  persistence: TroubleshootingLogPersistence
) {
  let storageAvailable = false;
  const store = createTroubleshootingLogStore({
    runtime: "android",
    version,
    sources: ["service-peer"],
    maxOwnedBytes: SERVICE_PEER_LOG_BYTES,
    persistence: {
      async read() {
        storageAvailable = false;
        const snapshot = await persistence.read();
        storageAvailable = true;
        return snapshot;
      },
      async write(snapshot) {
        storageAvailable = false;
        await persistence.write(snapshot);
        storageAvailable = true;
      },
    },
  });
  return {
    append: (event: TroubleshootingEvent) =>
      store.append("service-peer", [event]),
    async flush() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          store.flush().then(() => storageAvailable),
          new Promise<false>((resolve) => {
            timer = setTimeout(() => resolve(false), FLUSH_WAIT_MS);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
