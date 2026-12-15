import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

test("the service worker stays quiet without an Activity and retries once after connectivity returns", () => {
  const result = spawnSync(
    process.execPath,
    [resolve("tests/harness/android-service-network-activity.mjs")],
    { encoding: "utf8", timeout: 15_000 }
  );
  if (result.status !== 0)
    throw new Error(result.stderr || result.stdout || result.error?.message);
  expect(result.stdout).toContain("worker recovered without Activity");
});
