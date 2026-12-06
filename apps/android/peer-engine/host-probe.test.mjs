import { execFile } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const build = fileURLToPath(
  new URL("../scripts/build-service-peer-host.mjs", import.meta.url)
);

test("the packaged Node entry establishes a WebRTC Direct connection using the shared engine", async () => {
  const output = await mkdtemp(path.join(tmpdir(), "clipp-service-peer-test-"));
  try {
    await exec(process.execPath, [build, output]);
    const require = createRequire(import.meta.url);
    const nativeModules = path.dirname(
      path.dirname(require.resolve("esbuild/package.json"))
    );
    const { stdout } = await exec(
      process.execPath,
      [path.join(output, "peer-engine.mjs")],
      {
        env: { ...process.env, NODE_PATH: nativeModules },
        timeout: 20_000,
      }
    );
    assert.equal(stdout.trim(), "shared-engine-webrtc-direct-connected");
  } finally {
    await rm(output, { recursive: true });
  }
});
