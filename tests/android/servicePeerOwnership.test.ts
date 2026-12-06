import { createServicePeerOwnership } from "../../apps/android/src/servicePeerOwnership";

function control() {
  let phase: "stopped" | "starting" | "running" | "stopping" | "failed" =
    "stopped";
  let rendererActive = false;
  const calls: string[] = [];
  const options = {
    state: async () => phase,
    startForeground: async () => {
      expect(phase === "stopped" || phase === "failed").toBe(true);
      rendererActive = true;
      calls.push("foreground started");
    },
    suspendForeground: async () => {
      rendererActive = false;
      calls.push("foreground closed");
    },
    startService: async () => {
      expect(rendererActive).toBe(false);
      phase = "running";
      calls.push("service started");
    },
    stopService: async () => {
      phase = "stopped";
      calls.push("service process exited");
    },
    changed: () => {},
  };
  const ownership = createServicePeerOwnership(options);
  return {
    ownership,
    options,
    calls,
    setPhase: (value: typeof phase) => {
      phase = value;
    },
  };
}

test("the service starts only after the renderer closes and foreground resumes after service exit", async () => {
  const { ownership, calls } = control();
  await ownership.attach();
  await ownership.enable();
  await ownership.disable();
  expect(calls).toEqual([
    "foreground started",
    "foreground closed",
    "service started",
    "service process exited",
    "foreground started",
  ]);
});

test("a new Activity attaches to the running service without starting another owner", async () => {
  const { ownership, calls, setPhase } = control();
  setPhase("running");
  await ownership.attach();
  expect(ownership.mode()).toBe("service");
  expect(calls).toEqual([]);
});

test("failed startup cannot return ownership while the native worker is still stopping", async () => {
  const { ownership, calls, setPhase, options } = control();
  options.startService = async () => {
    setPhase("starting");
    throw new Error("start rejected");
  };
  options.stopService = async () => {
    setPhase("stopping");
    throw new Error("still stopping");
  };
  await ownership.attach();
  await expect(ownership.enable()).rejects.toThrow("start rejected");
  expect(ownership.mode()).toBe("transition");
  expect(calls).toEqual(["foreground started", "foreground closed"]);

  setPhase("failed");
  await ownership.attach();
  expect(calls).toEqual([
    "foreground started",
    "foreground closed",
    "foreground started",
  ]);
});

test("a failed renderer detach retains the current owner", async () => {
  const { ownership, calls, options } = control();
  options.suspendForeground = async () => {
    throw new Error("renderer still running");
  };
  await ownership.attach();
  await expect(ownership.detach()).rejects.toThrow("renderer still running");
  await ownership.attach();
  expect(ownership.mode()).toBe("foreground");
  expect(calls).toEqual(["foreground started"]);
});
