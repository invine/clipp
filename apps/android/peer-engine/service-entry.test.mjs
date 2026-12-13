import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { once } from "node:events";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  generateKeyPair,
  privateKeyToProtobuf,
  publicKeyToProtobuf,
} from "@libp2p/crypto/keys";
import { peerIdFromPrivateKey } from "@libp2p/peer-id";

const exec = promisify(execFile);
const build = fileURLToPath(
  new URL("../scripts/build-service-peer-host.mjs", import.meta.url)
);

test(
  "the worker uses the persisted identity and joins a bounded public state snapshot over ownership IPC",
  { timeout: 25_000 },
  async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "clipp-service-entry-")
    );
    const key = await generateKeyPair("Ed25519");
    const identity = {
      deviceId: peerIdFromPrivateKey(key).toString(),
      deviceName: "Synthetic service identity",
      privateKey: Buffer.from(privateKeyToProtobuf(key)).toString("base64"),
      publicKey: Buffer.from(publicKeyToProtobuf(key.publicKey)).toString(
        "base64"
      ),
      multiaddrs: [],
      createdAt: Date.now(),
    };
    const prefs = new Map([
      ["clipp-android:localDeviceIdentity", JSON.stringify(identity)],
    ]);
    const openCalls = new Map();
    const events = [];
    let diagnostics = null;
    const require = createRequire(import.meta.url);
    const nodeModules = path.dirname(
      path.dirname(require.resolve("esbuild/package.json"))
    );
    let child;
    let stderr = "";
    try {
      await exec(process.execPath, [build, directory, "--service"]);
      child = spawn(
        process.execPath,
        [path.join(directory, "service-engine.mjs"), "/unused", "3"],
        {
          env: { ...process.env, NODE_PATH: nodeModules },
          stdio: ["ignore", "ignore", "pipe", "pipe"],
        }
      );
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      const wire = child.stdio[3];
      const send = (value) => wire.write(JSON.stringify(value) + "\n");
      let sequence = 0;
      const call = (method, params = {}) =>
        new Promise((resolve, reject) => {
          const id = --sequence;
          openCalls.set(id, {
            resolve,
            reject: (error) =>
              reject(new Error(`${method}: ${error.message} ${stderr}`)),
          });
          send({ id, method, params });
        });
      child.once("exit", () => {
        for (const call of openCalls.values())
          call.reject(new Error(`worker exited: ${stderr}`));
      });
      const activeHistory = {
        clip: {
          id: "1c64ca05-7db2-4579-a57a-2fa17c8b9629",
          type: "text",
          content: "synthetic-page-boundary",
          originPeerId: identity.deviceId,
          capturedAt: Date.now(),
          shareExpiresAt: Date.now() + 60_000,
        },
        firstStoredAt: Date.now(),
        liveHandled: false,
      };
      const contentOffset = JSON.stringify({
        clips: [activeHistory.clip],
      }).indexOf(activeHistory.clip.content);
      assert.ok(contentOffset > 0);
      activeHistory.clip.content =
        "a".repeat(96 * 1024 - contentOffset - 1) +
        "🧪" +
        "large synthetic clip ".repeat(6_000);
      const historyRows = new Map([
        ["meta:imported-indexeddb-v1", true],
        ["generation:initial:" + activeHistory.clip.id, activeHistory],
      ]);
      createInterface({ input: wire }).on("line", (line) => {
        const message = JSON.parse(line);
        if (!message.method) {
          const current = openCalls.get(message.id);
          openCalls.delete(message.id);
          if (message.error) current.reject(new Error(message.error));
          else current.resolve(message.result);
          return;
        }
        const args = message.params;
        let result = null;
        switch (message.method) {
          case "event":
            events.push(args);
            break;
          case "preferences.get":
            result = { value: prefs.get(args.key) ?? null };
            break;
          case "preferences.set":
            prefs.set(args.key, args.value);
            break;
          case "preferences.remove":
            prefs.delete(args.key);
            break;
          case "diagnostics.read":
            result = { value: diagnostics };
            break;
          case "diagnostics.write":
            diagnostics = args.value;
            break;
          case "history.get":
            result = { value: historyRows.get(args.key) ?? null };
            break;
          case "history.scan":
            result = {
              entries: [...historyRows]
                .sort(([left], [right]) =>
                  left < right ? -1 : left > right ? 1 : 0
                )
                .filter(([key]) => args.after === null || key > args.after),
              next: null,
            };
            break;
          case "history.apply":
            for (const [key, value] of args.writes) historyRows.set(key, value);
            for (const key of args.deletes) historyRows.delete(key);
            break;
          case "continuity.getPlatformInfo":
            result = {
              apiLevel: 31,
              enabled: true,
              serviceRunning: true,
              notificationAvailability: "blocked",
            };
            break;
          case "continuity.getExplicitTextActions":
            result = { actions: "[]" };
            break;
          case "continuity.getPendingClipboardApplication":
            result = { clipId: null };
            break;
          default:
            send({ id: message.id, error: "unexpected_test_command" });
            return;
        }
        send({ id: message.id, result });
      });
      await assert.rejects(
        call("invoke", { method: "getStatePage", args: [null] }),
        /service_peer_owner_unavailable/
      );
      await call("start", { appVersion: "1.2.3" });
      let cursor = null;
      const chunks = [];
      do {
        const page = await call("invoke", {
          method: "getStatePage",
          args: [cursor],
        });
        assert.ok(page.chunk.length <= 96 * 1024);
        assert.doesNotMatch(page.chunk.at(-1) ?? "", /[\uD800-\uDBFF]/);
        assert.doesNotMatch(page.chunk.at(0) ?? "", /[\uDC00-\uDFFF]/);
        chunks.push(page.chunk);
        if (page.next) assert.notEqual(page.next, cursor);
        cursor = page.next;
      } while (cursor);
      assert.ok(chunks.length > 1);
      assert.ok(chunks[1].startsWith("🧪"));
      const state = JSON.parse(chunks.join(""));
      assert.equal(state.identity.deviceId, identity.deviceId);
      assert.equal(state.clips[0].id, activeHistory.clip.id);
      assert.ok(state.clips[0].content === activeHistory.clip.content);
      assert.equal("privateKey" in state.identity, false);
      assert.ok(
        events.some(
          ({ name, data }) =>
            name === "state" && data.connectedTrustedDeviceCount === 0
        )
      );
      assert.equal(
        await call("invoke", {
          method: "flushTroubleshootingLogs",
          args: [],
        }),
        true
      );
      assert.ok(
        JSON.parse(diagnostics).entries.some(
          (entry) =>
            entry.source === "service-peer" &&
            entry.version === "1.2.3" &&
            entry.event === "Android runtime opened"
        )
      );
      assert.equal(diagnostics.includes(identity.deviceId), false);
      assert.equal(diagnostics.includes(identity.privateKey), false);

      const exited = once(child, "exit");
      await call("stop");
      wire.end();
      assert.deepEqual(await exited, [0, null]);
    } finally {
      child?.kill();
      await rm(directory, { recursive: true, force: true });
    }
  }
);
