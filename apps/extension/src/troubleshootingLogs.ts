/// <reference types="chrome" />
import {
  createRelaySignInIncidents,
  composeRelaySignInReport,
} from "../../../packages/core/network/relaySignInIncidents";
import * as log from "../../../packages/core/logger";
import {
  createTroubleshootingLogForwarder,
  createTroubleshootingLogStore,
} from "../../../packages/core/runtime/troubleshootingLogs";
import { authorizedRelayUi } from "./managedRelayUi";

const ownerTarget = "troubleshooting-logs";
const offscreenTarget = "troubleshooting-logs-offscreen";
const databaseName = "clipp-troubleshooting";
const storeName = "reports";
const reportKey = "retained";

function createChromeLogPersistence(key: string) {
  let database: Promise<IDBDatabase> | undefined;
  function open() {
    return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(databaseName, 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore(storeName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).catch((error) => {
      database = undefined;
      throw error;
    }));
  }
  async function transaction<T>(
    mode: IDBTransactionMode,
    request: (store: IDBObjectStore) => IDBRequest<T>
  ): Promise<T> {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode, { durability: "strict" });
      const result = request(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(result.result);
      tx.onabort = () => reject(tx.error);
    });
  }
  return {
    read: () => transaction("readonly", (store) => store.get(key)),
    write: async (snapshot: unknown) => {
      await transaction("readwrite", (store) => store.put(snapshot, key));
    },
  };
}

function isLogLevel(value: unknown): value is log.LogLevel {
  return (
    value === "info" ||
    value === "debug" ||
    value === "warn" ||
    value === "error"
  );
}

type LogRequest = (message: unknown) => Promise<unknown>;

function ok(value: unknown): boolean {
  return (
    !!value && typeof value === "object" && "ok" in value && value.ok === true
  );
}

export function createChromeLogProducer(request: LogRequest) {
  return createTroubleshootingLogForwarder(async (events, dropped) =>
    ok(
      await request({ target: ownerTarget, action: "append", events, dropped })
    )
  );
}

export function requestChromeLogReport(
  request: LogRequest,
  producerAvailable: boolean
) {
  return request({ target: ownerTarget, action: "export", producerAvailable });
}

export function startChromeOffscreenLogs(runtime: typeof chrome.runtime) {
  const producer = createChromeLogProducer((message) =>
    runtime.sendMessage(message)
  );
  log.setTroubleshootingLogSink(producer.write);
  const backgroundUrl = runtime.getURL("service-worker-loader.js");
  runtime.onMessage.addListener((message, sender, reply) => {
    if (
      message?.target !== offscreenTarget ||
      sender.id !== runtime.id ||
      sender.url !== backgroundUrl
    )
      return;
    if (message.action === "flush") {
      log.flushTroubleshootingNetworkObservations();
      void producer.flush().then((available) => reply({ ok: available }));
      return true;
    }
    if (message.action === "level" && isLogLevel(message.level)) {
      log.setLogLevel(message.level);
      reply({ ok: true });
    }
  });
}

export function startChromeTroubleshootingLogs(
  runtime: typeof chrome.runtime,
  {
    popupUrl,
    optionsUrl,
    offscreenUrl,
  }: {
    popupUrl: string;
    optionsUrl: string;
    offscreenUrl: string;
  },
  persistence: import("../../../packages/core/runtime/troubleshootingLogs").TroubleshootingLogPersistence = createChromeLogPersistence(
    reportKey
  )
) {
  const incidents = createRelaySignInIncidents(
    createChromeLogPersistence("relay-sign-in-incidents")
  );
  const store = createTroubleshootingLogStore({
    runtime: "chrome",
    version: runtime.getManifest?.().version ?? "unknown",
    sources: ["worker", "offscreen", "extension-ui"],
    persistence,
  });
  log.setTroubleshootingLogSink((event) => {
    store.append("worker", [event]);
    void store.flush();
  });

  let level: log.LogLevel = "info";
  async function requestOffscreen(
    message: { action: "flush" } | { action: "level"; level: log.LogLevel }
  ) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.resolve(
          runtime.sendMessage({
            target: offscreenTarget,
            ...message,
          })
        ).then(ok),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), 2_500);
        }),
      ]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    incidents,
    applyLogLevel(next: log.LogLevel) {
      log.setLogLevel(next);
      if (next !== level) {
        level = next;
        log.info("Log level changed", { logLevel: next });
        void requestOffscreen({ action: "level", level });
      }
    },
    synchronizeOffscreen: () => requestOffscreen({ action: "level", level }),
    flushOffscreen: () => requestOffscreen({ action: "flush" }),
    handle(message: unknown, sender: chrome.runtime.MessageSender) {
      if (!message || typeof message !== "object") return;
      const request = message as Record<string, unknown>;
      if (request.target !== ownerTarget) return;
      const fromUi = authorizedRelayUi(
        sender,
        runtime.id,
        popupUrl,
        optionsUrl
      );
      const fromOffscreen =
        sender.id === runtime.id && sender.url === offscreenUrl;
      async function respond() {
        if (request.action === "append" && (fromUi || fromOffscreen)) {
          if (!Array.isArray(request.events)) return { ok: false };
          store.append(
            fromUi ? "extension-ui" : "offscreen",
            request.events,
            typeof request.dropped === "number" ? request.dropped : 0
          );
          await store.flush();
          return { ok: true };
        }
        if (request.action === "export" && fromUi) {
          const offscreenAvailable = await requestOffscreen({
            action: "flush",
          });
          const unavailable = [
            ...(offscreenAvailable ? [] : ["offscreen" as const]),
            ...(request.producerAvailable === true
              ? []
              : ["extension-ui" as const]),
          ];
          log.flushTroubleshootingNetworkObservations();
          return {
            ok: true,
            report: (
              await composeRelaySignInReport(
                await store.exportReport(unavailable),
                incidents
              )
            ).text,
          };
        }
        return { ok: false };
      }
      return respond();
    },
  };
}
