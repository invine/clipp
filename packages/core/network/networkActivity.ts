/** Runtime evidence about whether scheduled network work can run. */
export type NetworkActivity = "active" | "quiet" | "offline" | "suspended";

export function canAttemptNetwork(activity: NetworkActivity): boolean {
  return activity === "active" || activity === "quiet";
}

/** Keep a bounded operation cancellable on runtimes without AbortSignal.any. */
export function combineNetworkSignals(
  signal?: AbortSignal,
  deadline?: AbortSignal
): AbortSignal | undefined {
  if (!signal || !deadline) return signal ?? deadline;
  if (typeof AbortSignal.any === "function")
    return AbortSignal.any([signal, deadline]);

  const controller = new AbortController();
  const cancel = (source: AbortSignal) => {
    signal.removeEventListener("abort", cancelSignal);
    deadline.removeEventListener("abort", cancelDeadline);
    controller.abort(source.reason);
  };
  const cancelSignal = () => cancel(signal);
  const cancelDeadline = () => cancel(deadline);
  if (signal.aborted) cancelSignal();
  else if (deadline.aborted) cancelDeadline();
  else {
    signal.addEventListener("abort", cancelSignal, { once: true });
    deadline.addEventListener("abort", cancelDeadline, { once: true });
  }
  return controller.signal;
}

/** Shared deadline for opening an application or relay connection. */
export function networkDialOptions(
  signal?: AbortSignal,
  timeoutMs = 12_000
): { runOnLimitedConnection: true; signal?: AbortSignal } {
  const timeout =
    typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(timeoutMs)
      : undefined;
  return {
    runOnLimitedConnection: true,
    signal: combineNetworkSignals(signal, timeout),
  };
}
