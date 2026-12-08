import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
function absoluteEnvironment(name) {
  const value = process.env[name];
  assert.ok(
    value && path.isAbsolute(value),
    `An absolute ${name} path is required`
  );
  return value;
}

const source = fileURLToPath(new URL("../../", import.meta.url));
const sdk = absoluteEnvironment("ANDROID_HOME");
const javaHome = absoluteEnvironment("JAVA_HOME");
const runtime = absoluteEnvironment("CLIPP_ANDROID_FIXTURE_RUNTIME");
const artifacts = absoluteEnvironment("CLIPP_ANDROID_FIXTURE_ARTIFACTS");
const fixtureCa = absoluteEnvironment("NODE_EXTRA_CA_CERTS");
const serial = process.env.CLIPP_ANDROID_FIXTURE_SERIAL;
const avd = process.env.CLIPP_ANDROID_FIXTURE_AVD;
assert.match(serial ?? "", /^emulator-\d+$/);
assert.match(avd ?? "", /^[A-Za-z0-9_.-]+$/);

const [discoveryUrl, wssTcpPort, selectedFamily] = process.argv.slice(2);
assert.equal(process.argv.length, 5);
assert.match(discoveryUrl, /^https:\/\/127\.0\.0\.1:\d+\/v1\/relay$/);
assert.match(wssTcpPort, /^[0-9]{4,5}$/);
assert.ok(Number(wssTcpPort) <= 65535);
assert.ok(["websocket", "webrtc-direct"].includes(selectedFamily));

await mkdir(artifacts, { recursive: true });
const discovery = new URL(discoveryUrl);
assert.ok(discovery.port);
const caseRoot = await mkdtemp(path.join(artifacts, `auth-${selectedFamily}-`));
const packaged = path.join(caseRoot, "peer-host");
const assetDir = path.join(packaged, "assets", "peer-host");
const buildRoot = path.join(source, "apps", "android", "android");
const env = { ...process.env, JAVA_HOME: javaHome, ANDROID_HOME: sdk };
const adb = (...args) =>
  exec(path.join(sdk, "platform-tools", "adb"), ["-s", serial, ...args], {
    timeout: 40_000,
  });
const { stdout: avdName } = await adb("emu", "avd", "name");
assert.equal(avdName.split(/\r?\n/)[0], avd);
for (const [property, expected] of [
  ["sys.boot_completed", "1"],
  ["ro.build.version.sdk", "31"],
  ["ro.product.cpu.abi", "arm64-v8a"],
]) {
  assert.equal(
    (await adb("shell", "getprop", property)).stdout.trim(),
    expected
  );
}
await cp(runtime, packaged, { recursive: true });
const pem = await readFile(fixtureCa, "utf8");
assert.ok(pem.length < 8192);
await writeFile(path.join(assetDir, "relay-fixture-ca.pem"), pem);
await writeFile(
  path.join(assetDir, "relay-fixture.json"),
  JSON.stringify({
    discoveryUrl,
    expectedTransport: selectedFamily === "websocket" ? "wss" : selectedFamily,
  })
);
await exec(
  process.execPath,
  [
    path.join(source, "apps/android/scripts/build-service-peer-host.mjs"),
    assetDir,
  ],
  { cwd: source, env }
);
const reversePorts = [];
try {
  const gradle = await exec(
    "./gradlew",
    [
      "--offline",
      "-PclippAcceptance",
      `-PclippPeerHostProbe=${packaged}`,
      ":app:assembleAcceptance",
      ":app:assembleAcceptanceAndroidTest",
    ],
    { cwd: buildRoot, env, timeout: 50_000 }
  );
  await writeFile(
    path.join(caseRoot, "build.log"),
    gradle.stdout + gradle.stderr
  );
  const output = path.join(buildRoot, "app/build/outputs/apk");
  const apkRoot = path.join(caseRoot, "apk");
  await mkdir(apkRoot);
  const apk = path.join(apkRoot, "app-acceptance.apk");
  const androidTest = path.join(apkRoot, "app-acceptance-androidTest.apk");
  const tools = path.join(sdk, "build-tools", "35.0.0");
  const hashes = [];
  for (const [build, frozen, id] of [
    ["acceptance/app-acceptance.apk", apk, "com.clipp.app.acceptance"],
    [
      "androidTest/acceptance/app-acceptance-androidTest.apk",
      androidTest,
      "com.clipp.app.acceptance.test",
    ],
  ]) {
    await cp(path.join(output, build), frozen);
    await exec(path.join(tools, "apksigner"), ["verify", frozen], { env });
    const { stdout } = await exec(path.join(tools, "aapt"), [
      "dump",
      "badging",
      frozen,
    ]);
    assert.equal(stdout.match(/^package: name='([^']+)'/)?.[1], id);
    hashes.push(
      `${createHash("sha256")
        .update(await readFile(frozen))
        .digest("hex")}  ${path.basename(frozen)}`
    );
  }
  await writeFile(path.join(apkRoot, "SHA256SUMS"), hashes.join("\n") + "\n");
  for (const port of new Set([discovery.port, wssTcpPort])) {
    await adb("reverse", "--no-rebind", `tcp:${port}`, `tcp:${port}`);
    reversePorts.push(port);
  }
  await adb("install", "-r", "--no-incremental", apk);
  await adb("install", "-r", "--no-incremental", androidTest);
  const result = await adb(
    "shell",
    "am",
    "instrument",
    "-w",
    "-e",
    "class",
    "com.clipp.app.BackgroundPeerHostProbeTest#foregroundServiceExchangesAnAuthenticatedClipOverTheControlledRelay",
    "com.clipp.app.acceptance.test/androidx.test.runner.AndroidJUnitRunner"
  );
  await writeFile(
    path.join(caseRoot, "instrumentation.log"),
    result.stdout + result.stderr
  );
  assert.match(result.stdout, /OK \(1 test\)/);
} finally {
  const cleanup = await Promise.allSettled(
    reversePorts.map((port) => adb("reverse", "--remove", `tcp:${port}`))
  );
  assert.ok(
    cleanup.every(({ status }) => status === "fulfilled"),
    "fixture adb reverse cleanup failed"
  );
}
console.log(
  JSON.stringify({
    ok: true,
    selectedFamily,
    physicalConnectionsPerDevice: 1,
    clips: 1,
  })
);
