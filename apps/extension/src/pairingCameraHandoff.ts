/// <reference types="chrome" />

const mailbox = "clippPairingCameraHandoff";
const lifetimeMs = 60_000;
const managementPage = "src/options.html";

export type PairingCameraIntent = { identityId: string; draft: string };

type HandoffPort = {
  storage: {
    get(key: string): Promise<Record<string, unknown>>;
    set(entries: Record<string, unknown>): Promise<void>;
    remove(key: string): Promise<void>;
  };
  serialize<T>(operation: () => Promise<T>): Promise<T>;
  createPage(): Promise<number>;
  activatePage(tabId: number): Promise<unknown>;
  closePage(tabId: number): Promise<unknown>;
};

/** Source and destination share one trusted, transient draft slot per browser. */
export function createPairingCameraHandoff({
  storage,
  serialize,
  createPage,
  activatePage,
  closePage,
}: HandoffPort) {
  function take(tabId: number) {
    return serialize(async () => {
      const entry = (await storage.get(mailbox))[mailbox] as
        | Partial<PairingCameraIntent & { tabId: number; createdAt: number }>
        | undefined;
      if (entry?.tabId !== tabId) return;
      await storage.remove(mailbox);
      return entry;
    });
  }
  return {
    async open(
      intent: PairingCameraIntent,
      signal: AbortSignal
    ): Promise<"opened" | "cancelled" | "busy"> {
      if (signal.aborted) return "cancelled";
      let tabId: number | undefined;
      let activated = false;
      try {
        const staged = await serialize(async () => {
          const entry = (await storage.get(mailbox))[mailbox] as
            { createdAt?: unknown } | undefined;
          if (signal.aborted) return "cancelled";
          if (
            typeof entry?.createdAt === "number" &&
            Date.now() - entry.createdAt <= lifetimeMs
          )
            return "busy";
          const id = await createPage();
          tabId = id;
          if (signal.aborted) return "cancelled";
          await storage.set({
            [mailbox]: { tabId: id, createdAt: Date.now(), ...intent },
          });
          return id;
        });
        if (typeof staged !== "number") return staged;
        if (signal.aborted) return "cancelled";
        // Activating the tab closes the popup. Save and release the lock first.
        await activatePage(staged);
        activated = true;
        return "opened";
      } finally {
        if (!activated && tabId !== undefined)
          await Promise.allSettled([take(tabId), closePage(tabId)]);
      }
    },
    async claim(tabId: number): Promise<PairingCameraIntent | undefined> {
      const entry = await take(tabId);
      if (
        !entry ||
        typeof entry.createdAt !== "number" ||
        Date.now() - entry.createdAt > lifetimeMs ||
        typeof entry.identityId !== "string" ||
        typeof entry.draft !== "string"
      )
        return;
      return { identityId: entry.identityId, draft: entry.draft };
    },
  };
}

export function browserPairingCameraHandoff() {
  return createPairingCameraHandoff({
    storage: chrome.storage.session,
    serialize: async (operation) =>
      await navigator.locks.request(mailbox, operation),
    async createPage() {
      const tab = await chrome.tabs.create({
        url: "about:blank",
        active: false,
      });
      if (tab.id === undefined) throw Error("pairing_camera_tab_unavailable");
      return tab.id;
    },
    activatePage: (id) =>
      chrome.tabs.update(id, {
        url: chrome.runtime.getURL(managementPage),
        active: true,
      }),
    closePage: (id) => chrome.tabs.remove(id),
  });
}

export async function claimPairingCameraIntent() {
  // This page must retain its exact canonical URL for the management bridge.
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id !== undefined) return browserPairingCameraHandoff().claim(tab.id);
}
