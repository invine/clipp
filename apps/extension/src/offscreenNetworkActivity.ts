import type { NetworkActivity } from "../../../packages/core/network/networkActivity";

const ACTIVE_WINDOW_MS = 30_000;

/** The offscreen document is intentionally hidden even while Chrome is awake. */
export function createOffscreenNetworkActivity(options: {
  browser: EventTarget;
  document: EventTarget;
  isOnline(): boolean;
  onChange(activity: NetworkActivity): void;
}) {
  let activity: NetworkActivity | undefined;
  let activeUntil = 0;
  let frozen = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;

  function sample(): boolean {
    clearTimeout(timer);
    if (!running) return false;
    const remaining = activeUntil - Date.now();
    const next = frozen
      ? "suspended"
      : !options.isOnline()
        ? "offline"
        : remaining > 0
          ? "active"
          : "quiet";
    if (next === "active") timer = setTimeout(sample, remaining);
    if (next === activity) return false;
    activity = next;
    options.onChange(next);
    return true;
  }

  function freeze() {
    frozen = true;
    sample();
  }

  function resume() {
    frozen = false;
    sample();
  }

  return {
    current: (): NetworkActivity => activity ?? "quiet",
    start() {
      if (running) return;
      running = true;
      options.browser.addEventListener("online", sample);
      options.browser.addEventListener("offline", sample);
      options.document.addEventListener("freeze", freeze);
      options.document.addEventListener("resume", resume);
      sample();
    },
    markUse() {
      activeUntil = Date.now() + ACTIVE_WINDOW_MS;
      return sample();
    },
    stop() {
      running = false;
      clearTimeout(timer);
      options.browser.removeEventListener("online", sample);
      options.browser.removeEventListener("offline", sample);
      options.document.removeEventListener("freeze", freeze);
      options.document.removeEventListener("resume", resume);
      activity = undefined;
      activeUntil = 0;
      frozen = false;
    },
  };
}
