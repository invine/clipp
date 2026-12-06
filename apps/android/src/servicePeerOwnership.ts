export type ServicePeerPhase =
  "stopped" | "starting" | "running" | "stopping" | "failed";
type Owner = "none" | "foreground" | "service" | "transition";

type OwnershipOptions = {
  state(): Promise<ServicePeerPhase>;
  startForeground(): Promise<void>;
  suspendForeground(): Promise<void>;
  startService(): Promise<void>;
  stopService(disable: boolean): Promise<void>;
  changed(): void;
};

/** Makes the renderer revocable without handing a live Device Identity to two hosts. */
export function createServicePeerOwnership(options: OwnershipOptions) {
  let mode: Owner = "none";
  let queue = Promise.resolve();

  function serialize(operation: () => Promise<void>) {
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  }

  function mark(next: Owner) {
    if (mode === next) return;
    mode = next;
    options.changed();
  }

  async function suspendForeground() {
    mark("transition");
    // Failed renderer shutdown does not imply that its sockets closed.
    try {
      await options.suspendForeground();
    } catch (error) {
      mark("foreground");
      throw error;
    }
  }

  async function attachCurrent() {
    const phase = await options.state();
    if (phase === "running") {
      if (mode === "foreground") throw new Error("service_peer_owner_conflict");
      mark("service");
    } else if (phase === "starting" || phase === "stopping") {
      if (mode === "foreground") throw new Error("service_peer_owner_conflict");
      mark("transition");
    } else if (mode !== "foreground") {
      await options.startForeground();
      mark("foreground");
    }
  }

  return {
    mode: () => mode,
    attach: () => serialize(attachCurrent),
    enable: () =>
      serialize(async () => {
        await attachCurrent();
        if (mode === "service") return;
        if (mode !== "foreground") throw new Error("service_peer_handoff_busy");
        await suspendForeground();
        try {
          await options.startService();
          if ((await options.state()) !== "running")
            throw new Error("service_peer_start_unconfirmed");
          mark("service");
        } catch (error) {
          await options.stopService(false).catch(() => {});
          await attachCurrent().catch(() => {});
          throw error;
        }
      }),
    disable: () =>
      serialize(async () => {
        if (mode === "foreground") {
          await options.stopService(true);
          return;
        }
        mark("transition");
        await options.stopService(true);
        await attachCurrent();
      }),
    detach: () =>
      serialize(async () => {
        if (mode === "foreground") await suspendForeground();
        mark("none");
      }),
  };
}
