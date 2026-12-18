import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import { bundleMetadata, sourceMetadata } from "./delivery/android-package.mjs";

const android = "apps/android/android";
const alias = "clipp-upload";
const usage =
  "npm run android:play -- [check | sign <unsigned.aab> | verify <signed.aab>]";
const sha256 = (file) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

function run(command, args, failure, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
    ...options,
  });
  // Keep child diagnostics (including private configuration) out of the handoff.
  if (result.status !== 0) throw new Error(failure);
  return result.stdout;
}

function jdk(tool, args, failure) {
  const binary = process.env.JAVA_HOME
    ? path.join(process.env.JAVA_HOME, "bin", tool)
    : tool;
  return run(binary, ["-J-Duser.language=en", ...args], failure);
}

function preflight() {
  // Git lists the primary checkout first, even from a linked release worktree.
  const first = run(
    "git",
    ["worktree", "list", "--porcelain", "-z"],
    "Cannot locate the primary Clipp checkout."
  ).split("\0")[0];
  if (!first.startsWith("worktree "))
    throw new Error("Missing primary worktree.");
  const primary = first.slice("worktree ".length);
  const profile = path.join(primary, ".local/android-play.json");
  let config;
  try {
    config = JSON.parse(readFileSync(profile, "utf8"));
  } catch {
    throw new Error(
      `Missing or invalid ${profile}. See docs/delivery.md#play-console.`
    );
  }
  const { certificateSha256, trackUrl } = config ?? {};
  if (
    !/^[a-f0-9]{64}$/i.test(certificateSha256) ||
    !/^https:\/\/play\.google\.com\/console\/u\/\d+\/developers\/\d+\/app\/\d+\/tracks\/\d+\?tab=releases$/.test(
      trackUrl
    )
  ) {
    throw new Error(
      `Invalid upload fingerprint or Play track URL in ${profile}.`
    );
  }
  const dir = path.join(primary, android, ".local-signing");
  const store = [
    "-storetype",
    "PKCS12",
    "-keystore",
    path.join(dir, "clipp-upload.p12"),
    "-storepass:file",
    path.join(dir, "upload-password.txt"),
  ];
  const info = jdk(
    "keytool",
    ["-list", "-v", ...store, "-alias", alias],
    `Check JDK 21 and the ${alias} identity in ${dir} (clipp-upload.p12 and upload-password.txt).`
  );
  const fingerprint = /SHA256:\s*([\da-f:]+)/i
    .exec(info)?.[1]
    .replaceAll(":", "")
    .toLowerCase();
  if (
    !info.includes("PrivateKeyEntry") ||
    fingerprint !== certificateSha256.toLowerCase()
  ) {
    throw new Error(
      "The upload key does not match the pinned Clipp certificate."
    );
  }
  const source = sourceMetadata(process.cwd());
  if (source.applicationId !== "com.clipp.app")
    throw new Error("Expected the Clipp production application.");
  return {
    store,
    source,
    destination: {
      browser: "iab",
      track: "internal",
      trackUrl,
      certificateSha256: fingerprint,
    },
  };
}

function checkManifest(file, source) {
  const xml = run(
    "./gradlew",
    ["--offline", "--console=plain", "-q", ":app:clippDumpBundleManifest"],
    "Cannot inspect AAB. Check the Android SDK and cached Gradle dependencies for :app:clippDumpBundleManifest.",
    { cwd: android, env: { ...process.env, CLIPP_ANDROID_BUNDLE_PATH: file } }
  );
  bundleMetadata(xml, source);
}

function verify(file, store) {
  const verified = jdk(
    "jarsigner",
    ["-verify", "-strict", ...store, file, alias],
    "AAB failed strict verification against the Clipp upload key."
  );
  if (!verified.includes("jar verified."))
    throw new Error("AAB signature missing.");
}

// Only expose the final path after verification. A retry cannot replace an existing AAB.
function sign(input, { store, source }) {
  const output = input.replace(/(-unsigned)?\.aab$/, "-upload.aab");
  if (existsSync(output))
    throw new Error(`Output already exists. Verify it before reuse: ${output}`);
  const temp = mkdtempSync(path.join(path.dirname(input), ".clipp-sign-"));
  try {
    const snapshot = path.join(temp, "unsigned.aab");
    const signed = path.join(temp, "signed.aab");
    copyFileSync(input, snapshot);
    const unsignedSha256 = sha256(snapshot);
    const state = jdk(
      "keytool",
      ["-printcert", "-jarfile", snapshot],
      "Cannot inspect input signature."
    );
    if (state.trim() !== "Not a signed jar file")
      throw new Error(
        "Expected an unsigned AAB. Use verify for a signed bundle."
      );
    checkManifest(snapshot, source);
    jdk(
      "jarsigner",
      [...store, "-signedjar", signed, snapshot, alias],
      "AAB signing failed."
    );
    verify(signed, store);
    const aabSha256 = sha256(signed);
    linkSync(signed, output);
    return { aab: output, aabSha256, unsignedSha256 };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function main([action = "check", file, ...extra]) {
  if (action === "--help") return console.log(usage);
  if (
    extra.length ||
    (action === "check"
      ? file !== undefined
      : !["sign", "verify"].includes(action) || !file?.endsWith(".aab"))
  )
    throw new Error(usage);
  const context = preflight();
  const { applicationId, versionCode, versionName } = context.source;
  const result = {
    action,
    applicationId,
    versionCode,
    versionName,
    ...context.destination,
  };
  if (file) {
    const aab = path.resolve(file);
    if (!lstatSync(aab).isFile())
      throw new Error("Expected a regular AAB file.");
    if (action === "sign") Object.assign(result, sign(aab, context));
    else {
      const aabSha256 = sha256(aab);
      checkManifest(aab, context.source);
      verify(aab, context.store);
      if (sha256(aab) !== aabSha256)
        throw new Error("AAB changed during verification.");
      Object.assign(result, { aab, aabSha256 });
    }
  }
  console.log(JSON.stringify(result, null, 2));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
