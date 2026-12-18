import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const cli = path.resolve("scripts/android-play.mjs");
const trackUrl =
  "https://play.google.com/console/u/0/developers/1/app/2/tracks/3?tab=releases";
const certificateSha256 = "ab".repeat(32);
const digest = (text) => createHash("sha256").update(text).digest("hex");

// Real linked checkout, controlled JDK and Gradle. CI has no signing material.
function fixture(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "clipp play-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const primary = path.join(root, "primary");
  const cwd = path.join(root, "release");
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-b", "main", primary);
  git(
    "-C",
    primary,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--allow-empty",
    "-m",
    "Fixture"
  );
  git("-C", primary, "worktree", "add", "--detach", cwd);

  const dir = path.join(primary, "apps/android/android/.local-signing");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "upload-password.txt"), "fixture-secret");
  writeFileSync(path.join(dir, "clipp-upload.p12"), "fixture-key");
  mkdirSync(path.join(primary, ".local"));
  const profile = path.join(primary, ".local/android-play.json");
  writeFileSync(profile, JSON.stringify({ certificateSha256, trackUrl }));
  const android = path.join(cwd, "apps/android/android");
  mkdirSync(path.join(android, "app"), { recursive: true });
  writeFileSync(
    path.join(android, "app/build.gradle"),
    'applicationId "com.clipp.app"\nversionCode 42\nversionName "1.2.3"'
  );
  writeFileSync(
    path.join(android, "variables.gradle"),
    "minSdkVersion = 24\ntargetSdkVersion = 36\ncompileSdkVersion = 36"
  );
  const executable = (name, body) =>
    writeFileSync(name, "#!/bin/sh\nset -eu\n" + body, { mode: 0o700 });
  executable(
    path.join(android, "gradlew"),
    `
    test -f "$CLIPP_ANDROID_BUNDLE_PATH"
    echo '<manifest package="com.clipp.app" android:versionCode="42" android:versionName="1.2.3">'
    echo '<uses-sdk android:minSdkVersion="24" android:targetSdkVersion="36"/>'
  `
  );
  mkdirSync(path.join(root, "bin"));
  const keyArgs = `
    case "$*" in
      *"-keystore $EXPECTED/clipp-upload.p12 -storepass:file $EXPECTED/upload-password.txt"*"clipp-upload"*) ;;
      *) echo fixture-secret >&2; exit 1 ;;
    esac
  `;
  executable(
    path.join(root, "bin/keytool"),
    `
    if [ "$2" = -printcert ]; then
      if grep -q signed: "$4"; then echo signed; else echo 'Not a signed jar file'; fi
      exit
    fi
    ${keyArgs}
    test -f "$EXPECTED/upload-password.txt" || { echo fixture-secret >&2; exit 1; }
    echo 'Entry type: PrivateKeyEntry'
    echo 'SHA256: ${certificateSha256.match(/../g).join(":").toUpperCase()}'
  `
  );
  executable(
    path.join(root, "bin/jarsigner"),
    `
    ${keyArgs}
    if [ "$2" = -verify ]; then
      test "$3" = -strict
      shift 9
      grep -qx signed:bundle "$1"
      echo 'jar verified.'
    else
      test "$8" = -signedjar
      shift 8
      printf 'signed:' > "$1"
      cat "$2" >> "$1"
    fi
  `
  );
  const invoke = (...args) =>
    spawnSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, JAVA_HOME: root, EXPECTED: dir },
    });
  const success = (...args) => {
    const result = invoke(...args);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /fixture-secret|\.p12|upload-password/);
    return JSON.parse(result.stdout);
  };
  const fail = (...args) => {
    const result = invoke(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /fixture-secret/);
    return result.stderr;
  };
  const input = path.join(cwd, "app-unsigned.aab");
  const output = path.join(cwd, "app-upload.aab");
  writeFileSync(input, "bundle");
  return { profile, dir, android, input, output, success, fail };
}

test("preflight uses primary signing files, release source and embedded internal track", (t) => {
  const f = fixture(t);
  assert.deepEqual(f.success(), {
    action: "check",
    applicationId: "com.clipp.app",
    versionCode: "42",
    versionName: "1.2.3",
    browser: "iab",
    track: "internal",
    trackUrl,
    certificateSha256,
  });
  assert.match(f.fail("publish"), /npm run android:play/);
  rmSync(path.join(f.dir, "upload-password.txt"));
  assert.match(f.fail(), /\.local-signing/);
});

test("wrong key and non-Play URL block signing", (t) => {
  const f = fixture(t);
  writeFileSync(
    f.profile,
    JSON.stringify({ certificateSha256: "00".repeat(32), trackUrl })
  );
  assert.match(f.fail("sign", f.input), /pinned/);
  writeFileSync(
    f.profile,
    JSON.stringify({
      certificateSha256,
      trackUrl: trackUrl.replace("google.com", "example.org"),
    })
  );
  assert.match(f.fail("sign", f.input), /track URL/);
  assert.equal(existsSync(f.output), false);
});

test("sign and resume bind both hashes without replacing either artifact", (t) => {
  const f = fixture(t);
  const signed = f.success("sign", f.input);
  assert.equal(signed.aab, f.output);
  assert.equal(signed.unsignedSha256, digest("bundle"));
  assert.equal(signed.aabSha256, digest("signed:bundle"));
  assert.equal(f.success("verify", signed.aab).aabSha256, signed.aabSha256);
  assert.match(f.fail("sign", f.input), /already exists/);
  assert.match(f.fail("sign", signed.aab), /unsigned AAB/);
  assert.equal(readFileSync(f.input, "utf8"), "bundle");
  assert.equal(readFileSync(f.output, "utf8"), "signed:bundle");
});

test("signature failure or wrong manifest leaves no upload artifact", (t) => {
  const f = fixture(t);
  assert.match(f.fail("verify", f.input), /strict verification/);
  writeFileSync(f.input, "bad");
  assert.match(f.fail("sign", f.input), /strict verification/);
  writeFileSync(
    path.join(f.android, "app/build.gradle"),
    'applicationId "com.clipp.app"\nversionCode 43\nversionName "1.2.3"'
  );
  assert.match(f.fail("sign", f.input), /versionCode/);
  assert.equal(existsSync(f.output), false);
});
