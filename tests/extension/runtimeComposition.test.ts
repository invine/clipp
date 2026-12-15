import { execFileSync } from "node:child_process";

it("the production worker exposes isolated readonly reset observations and retires offscreen work when reload fails", () => {
  execFileSync(
    process.execPath,
    ["tests/harness/chrome-runtime-composition.mjs"],
    {
      cwd: process.cwd(),
      stdio: "pipe",
      timeout: 20_000,
    }
  );
});

it("suspends the Chrome worker without stopping live offscreen networking and adopts or recovers its document", () => {
  execFileSync(
    process.execPath,
    ["tests/harness/chrome-runtime-composition.mjs", "--worker-restart"],
    { cwd: process.cwd(), stdio: "pipe", timeout: 20_000 }
  );
});
