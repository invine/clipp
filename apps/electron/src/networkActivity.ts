import { networkInterfaces } from "node:os";
import type { Net, PowerMonitor } from "electron";
import {
  canAttemptNetwork,
  type NetworkActivity,
} from "../../../packages/core/network/networkActivity.js";

const IDLE_THRESHOLD_SECONDS = 60;
const SAMPLE_INTERVAL_MS = 5_000;

function available<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    // Platform probes are optional. Unknown availability permits bounded retries.
    return undefined;
  }
}

function localRouteKey(): string {
  return Object.entries(networkInterfaces())
    .flatMap(([name, addresses]) =>
      (addresses ?? [])
        .filter(({ internal }) => !internal)
        .map(({ address }) => `${name}:${address}`)
    )
    .sort()
    .join(",");
}

export function observeElectronNetworkActivity({
  power,
  net,
  onActivity,
  onRouteChanged,
}: {
  power: PowerMonitor | undefined;
  net: Net | undefined;
  onActivity: (activity: NetworkActivity) => void;
  onRouteChanged: () => void;
}) {
  const powerEvents: NodeJS.EventEmitter | undefined = power;
  let activity: NetworkActivity = "active";
  let running = false;
  let suspended = false;
  let locked = false;
  let nextSample = 0;
  let route: string | undefined;

  function refresh(): void {
    if (!running) return;
    nextSample = performance.now() + SAMPLE_INTERVAL_MS;
    if (suspended) {
      update("suspended");
      return;
    }
    if (available(() => net?.isOnline()) === false) {
      update("offline");
      return;
    }

    const previousRoute = route;
    route = available(localRouteKey);
    const idle = available(() =>
      power?.getSystemIdleState(IDLE_THRESHOLD_SECONDS)
    );
    const next =
      locked || idle === "idle" || idle === "locked" ? "quiet" : "active";
    const transitionAdvancesRetry =
      activity !== next && (!canAttemptNetwork(activity) || next === "active");
    update(next);
    if (
      !transitionAdvancesRetry &&
      previousRoute !== undefined &&
      route !== undefined &&
      route !== previousRoute
    ) {
      onRouteChanged();
    }
  }

  function update(next: NetworkActivity): void {
    if (next === activity) return;
    activity = next;
    onActivity(next);
  }

  const listeners = [
    [
      "suspend",
      () => {
        suspended = true;
        refresh();
      },
    ],
    [
      "resume",
      () => {
        suspended = false;
        refresh();
      },
    ],
    [
      "lock-screen",
      () => {
        locked = true;
        refresh();
      },
    ],
    [
      "unlock-screen",
      () => {
        locked = false;
        refresh();
      },
    ],
    ["on-battery", refresh],
    ["on-ac", refresh],
  ] as const;

  return {
    activity: () => activity,
    start() {
      if (running) return;
      running = true;
      for (const [event, listener] of listeners)
        powerEvents?.on(event, listener);
      refresh();
    },
    sample() {
      // Use the existing clipboard poll as the awake sampling opportunity.
      if (running && !suspended && performance.now() >= nextSample) refresh();
    },
    stop() {
      if (!running) return;
      running = false;
      for (const [event, listener] of listeners)
        powerEvents?.off(event, listener);
    },
  };
}
