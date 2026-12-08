import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const [nodeArchive, addonArchive, compiler, output, mode, ...extra] =
  process.argv.slice(2);
if (
  extra.length > 0 ||
  (mode !== undefined && mode !== "--service") ||
  ![nodeArchive, addonArchive, compiler, output].every(path.isAbsolute)
) {
  throw new Error(
    "Usage: node prepare-service-peer-host.mjs <Node zip> <Android add-on tgz> <NDK arm64 clang++> <new output directory> [--service] (absolute paths)"
  );
}

const nodeSha256 =
  "87ac319660b9dbff1c3a878d5dec2e15560a42f04d7660c8ddaf87c24627ac82";
const lockfile = JSON.parse(
  await readFile(new URL("../../../package-lock.json", import.meta.url), "utf8")
);
const addonName = "@node-datachannel/android-arm64";
const addon = lockfile.packages[`node_modules/${addonName}`];
const datachannel =
  lockfile.packages[
    "node_modules/@libp2p/webrtc/node_modules/node-datachannel"
  ] ?? lockfile.packages["node_modules/node-datachannel"];
if (datachannel?.optionalDependencies?.[addonName] !== addon?.version) {
  throw new Error(
    "The Android add-on version must match libp2p's node-datachannel dependency"
  );
}
const addonIntegrity = addon?.integrity ?? "";

async function digest(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest(encoding);
}

if ((await digest(nodeArchive, "sha256", "hex")) !== nodeSha256) {
  throw new Error(
    "Node.js Mobile archive SHA-256 differs from the published digest"
  );
}
if (
  !addonIntegrity.startsWith("sha512-") ||
  "sha512-" + (await digest(addonArchive, "sha512", "base64")) !==
    addonIntegrity
) {
  throw new Error(
    "Android data-channel archive SHA-512 differs from package-lock.json"
  );
}

const source = (file) => fileURLToPath(new URL(file, import.meta.url));
await mkdir(output);
try {
  const nativeSources = await mkdtemp(path.join(tmpdir(), "clipp-peer-host-"));
  try {
    await exec("unzip", [
      "-q",
      nodeArchive,
      "include/node/*",
      "bin/arm64-v8a/libnode.so",
      "-d",
      nativeSources,
    ]);
    await exec("tar", [
      "-xzf",
      addonArchive,
      "-C",
      nativeSources,
      "package/node_datachannel.node",
    ]);

    const assets = path.join(output, "assets", "peer-host");
    const libraries = path.join(output, "jniLibs", "arm64-v8a");
    await mkdir(assets, { recursive: true });
    await mkdir(libraries, { recursive: true });

    const nodeLibrary = path.join(libraries, "libnode.so");
    await copyFile(
      path.join(nativeSources, "bin/arm64-v8a/libnode.so"),
      nodeLibrary
    );
    const addonLibrary = path.join(libraries, "libnode_datachannel.so");
    await copyFile(
      path.join(nativeSources, "package/node_datachannel.node"),
      addonLibrary
    );
    // The npm binary expects Node in the executable's global symbol scope.
    // An Android app needs an explicit N-API library dependency.
    await exec("patchelf", [
      "--page-size",
      "16384",
      "--add-needed",
      "libnode.so",
      addonLibrary,
    ]);

    const { stdout } = await exec(compiler, [
      "--print-file-name=libc++_shared.so",
    ]);
    await copyFile(stdout.trim(), path.join(libraries, "libc++_shared.so"));
    await exec(compiler, [
      "-std=c++20",
      "-shared",
      "-fPIC",
      "-O2",
      "-Wl,--no-undefined",
      "-Wl,-z,max-page-size=16384",
      "-isystem",
      path.join(nativeSources, "include/node"),
      source("../peer-engine/native/host-probe.cc"),
      nodeLibrary,
      "-o",
      path.join(libraries, "libclipp_peer_host.so"),
    ]);

    await exec(process.execPath, [
      source("./build-service-peer-host.mjs"),
      assets,
      ...(mode ? [mode] : []),
    ]);
    await copyFile(
      source("../peer-engine/android-datachannel.cjs"),
      path.join(assets, "android-datachannel.cjs")
    );
  } finally {
    await rm(nativeSources, { recursive: true, force: true });
  }
} catch (error) {
  await rm(output, { recursive: true, force: true });
  throw error;
}
