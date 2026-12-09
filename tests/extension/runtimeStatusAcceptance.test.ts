jest.mock(
  "@multiformats/multiaddr",
  () => ({ multiaddr: (value: string) => ({ toString: () => value }) }),
  { virtual: true }
);

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { createExtensionUiAdapter } from "../../apps/extension/src/uiRuntimeAdapter";
import { createUiSession } from "../../packages/ui/src/uiSession";
import type { RelayConfiguration } from "../../packages/core/network/managedRelays";

// Execute the registered public message handlers and their real forwarding code.
// Chrome messaging and the already-started libp2p transport are the boundaries;
// no forwarding helper or authorization/generation implementation is replaced.
function source(file: string) {
  return ts.createSourceFile(
    file,
    fs.readFileSync(path.resolve(file), "utf8"),
    ts.ScriptTarget.Latest,
    true
  );
}
function functions(file: string, names: string[]) {
  return source(file)
    .statements.filter(
      (node) =>
        ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? "")
    )
    .map((node) => node.getText().replace(/^export /, ""))
    .join("\n");
}
function listener(file: string, marker: string) {
  const node = source(file).statements.find(
    (node) =>
      ts.isExpressionStatement(node) &&
      node.getText().startsWith("chrome.runtime.onMessage.addListener(") &&
      node.getText().includes(marker)
  );
  if (!node) throw new Error(`public listener missing: ${file}`);
  return node.getText();
}
function execute(code: string, context: vm.Context) {
  vm.runInContext(
    ts.transpileModule(code, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.None,
      },
    }).outputText,
    context
  );
}
function connectedRuntime(compiled = true, networkAvailable = true) {
  const id = "a".repeat(32),
    backgroundUrl = `chrome-extension://${id}/service-worker-loader.js`;
  const backgroundFile = "apps/extension/src/background.ts";
  const offscreenFile = "apps/extension/src/offscreen.ts";
  const generationFenced = fs
    .readFileSync(offscreenFile, "utf8")
    .includes('error: "identity_runtime_retired"');
  let background: (...args: any[]) => unknown = () => {},
    offscreen: (...args: any[]) => unknown = () => {};
  const base = { Promise, Set, Map, setTimeout, Error };
  const relayConfiguration = jest.requireActual(
    path.resolve("apps/extension/src/managedRelayConfiguration.ts")
  );
  const worker = vm.createContext({
    ...base,
    ...relayConfiguration,
    chrome: {
      runtime: {
        id,
        onMessage: {
          addListener: (fn: typeof background) => {
            background = fn;
          },
        },
        sendMessage: (message: any, respond: (value: unknown) => void) =>
          message.action === "setManagedRelays"
            ? respond({ ok: true })
            : offscreen(message, { id, url: backgroundUrl }, respond),
      },
    },
  });
  execute(
    `const offscreenGeneration = "synthetic-offscreen";
class OffscreenUnavailableError extends Error {}
const startupResetChecked = true, startupResetReady = Promise.resolve(), offscreenReady = () => Promise.resolve();
const clipboardSync = { isAutoSync: () => true };
let managedConfigurations = [], managedStates = [], persistedConfigurations = [], managedConfigurationUpdate = Promise.resolve();
const managedConfigurationsReady = Promise.resolve();
const POPUP_URL = "chrome-extension://${id}/src/popup.html", OPTIONS_URL = "chrome-extension://${id}/src/options.html";
const managedCredentials = { eraseCredentials: async () => {} };
const managedConfigurationStore = { readNewModel: async () => persistedConfigurations, writeNewModel: async (next) => { persistedConfigurations = next; } };
const sharedRuntime = { publishState: async () => {} };`,
    worker
  );
  if (generationFenced) {
    execute(
      functions("packages/core/runtime/identityInitialization.ts", [
        "createIdentityBoundWorkFence",
      ]),
      worker
    );
    execute(
      'const uuidv4 = () => "synthetic-generation"; const identityWork = createIdentityBoundWorkFence();',
      worker
    );
  }
  execute(
    functions("apps/extension/src/managedRelayUi.ts", ["authorizedRelayUi"]),
    worker
  );
  if (relayConfiguration.createChromeRelayMutationOwner) {
    const owner = source(backgroundFile).statements.find(
      (node) =>
        ts.isVariableStatement(node) &&
        node.declarationList.declarations.some(
          (declaration) => declaration.name.getText() === "relayMutationOwner"
        )
    );
    if (!owner) throw new Error("actual relay mutation owner missing");
    execute(owner.getText(), worker);
  }
  execute(
    functions(backgroundFile, [
      "assertCurrentOffscreen",
      "requestOffscreen",
      "sendOffscreen",
    ]) + listener(backgroundFile, 'msg.type === "getStatus"'),
    worker
  );
  const document = vm.createContext({
    ...base,
    chrome: {
      runtime: {
        id,
        getURL: (value: string) => `chrome-extension://${id}/${value}`,
        onMessage: {
          addListener: (fn: typeof offscreen) => {
            offscreen = fn;
          },
        },
      },
    },
    window: { __clippAcceptanceEarlyMemoryClipboard: compiled },
  });
  execute(
    `const BACKGROUND_URL = ${JSON.stringify(backgroundUrl)}; let runtimeGeneration;
const networkAvailable = ${networkAvailable};
const started = true, acceptanceMemory = ${compiled}, acceptanceTransport = ${compiled ? '"wss"' : "undefined"};
const transport = {getConnectedPeers: () => ["synthetic-peer"], getPeerConnectionInfo: () => [{privateCanary: "SYNTHETIC_STATUS_PRIVATE_CANARY"}]};`,
    document
  );
  execute(
    functions("apps/extension/src/managedRelayControl.ts", [
      "authorizedBackgroundControl",
      "isManagedRelayControlAction",
    ]) +
      functions("apps/extension/src/clipboardBridge.ts", [
        "isExtensionClipboardRequest",
      ]) +
      functions("apps/extension/src/networkBridge.ts", [
        "isExtensionReachabilityRequest",
      ]) +
      functions(offscreenFile, ["peerSnapshot"]) +
      listener(offscreenFile, 'msg?.target !== "offscreen"'),
    document
  );
  const request = (handler: typeof background, message: unknown, url: string) =>
    new Promise<any>((resolve) => handler(message, { id, url }, resolve));
  const pageUrl = `chrome-extension://${id}/src/options.html`;
  const message = (value: unknown, senderUrl = pageUrl) =>
    request(background, value, senderUrl);
  return {
    generationFenced,
    fieldScoped: true,
    message,
    saveRelay(configuration: unknown) {
      const adapter = createExtensionUiAdapter({
        runtime: {
          id,
          lastError: undefined,
          sendMessage: (value: unknown, reply: (value: unknown) => void) => {
            void message(value).then(reply);
          },
          onMessage: {
            addListener() {},
            removeListener() {},
          },
        } as unknown as typeof chrome.runtime,
        surface: "page",
        session: createUiSession(),
        clipboard: { readText: async () => "", writeText: async () => {} },
        focus: { hasFocus: () => true, subscribe: () => () => {} },
        subscribeReturn: () => () => {},
        poll: () => () => {},
      });
      const mutate = adapter.actions.onMutateManagedRelay;
      if (!mutate) throw new Error("actual page relay Save contract missing");
      return mutate({
        type: "add",
        configuration: configuration as RelayConfiguration,
      });
    },
    status: () =>
      request(
        background,
        { type: "getStatus" },
        `chrome-extension://${id}/src/options.html`
      ),
    direct: (runtimeGeneration?: string) =>
      request(
        offscreen,
        {
          target: "offscreen",
          action: "getStatus",
          ...(runtimeGeneration ? { runtimeGeneration } : {}),
        },
        `chrome-extension://${id}/src/options.html`
      ),
    missingGeneration: () =>
      request(
        offscreen,
        { target: "offscreen", action: "getStatus" },
        backgroundUrl
      ),
    stale: () =>
      request(
        offscreen,
        {
          target: "offscreen",
          action: "getStatus",
          runtimeGeneration: "retired-generation",
        },
        backgroundUrl
      ),
  };
}

test("options reads actual offscreen acceptance flags through the background-owned status query", async () => {
  const runtime = connectedRuntime();
  expect(await runtime.status()).toEqual({
    peerCount: 1,
    autoSync: true,
    started: true,
    acceptanceMemoryClipboard: true,
    relayAcceptanceTransport: "wss",
  });
  if (runtime.generationFenced) {
    expect(await runtime.direct()).toEqual({
      ok: false,
      error: "offscreen_control_unauthorized",
    });
    expect(await runtime.missingGeneration()).toEqual({
      ok: false,
      error: "identity_runtime_retired",
    });
    expect(await runtime.stale()).toEqual({
      ok: false,
      error: "identity_runtime_retired",
    });
  }
});

test("offline status hides retained peers and preserves genuine offscreen acceptance proof", async () => {
  expect(await connectedRuntime(true, false).status()).toEqual({
    peerCount: 0,
    autoSync: true,
    started: true,
    acceptanceMemoryClipboard: true,
    relayAcceptanceTransport: "wss",
  });
});

test("ordinary offscreen builds cannot acquire acceptance proof from the status bridge", async () => {
  expect(await connectedRuntime(false).status()).toEqual({
    peerCount: 1,
    autoSync: true,
    started: true,
  });
});

test("the actual page relay Save contract reaches its registered background configuration owner", async () => {
  const runtime = connectedRuntime();
  const configuration = {
    key: "normal-form-generated-key",
    name: "Pairing relay",
    kind: "managed",
    discoveryUrl: "https://relay.example/v1/relay",
  };
  const result = await runtime.saveRelay(configuration);
  if (runtime.fieldScoped)
    expect(result).toMatchObject({
      status: "applied",
      configurationApplied: true,
    });
  expect(await runtime.message({ type: "managedRelayGet" })).toMatchObject({
    ok: true,
    configurations: [configuration],
  });
  expect(
    await runtime.message(
      { type: "managedRelayGet" },
      "chrome-extension://" + "a".repeat(32) + "/content.html"
    )
  ).toEqual({ ok: false, error: "relay_ui_unauthorized" });
  if (runtime.fieldScoped) {
    expect(
      await runtime.message({
        type: "managedRelaySet",
        configurations: [configuration],
      })
    ).toEqual({ ok: false, error: "invalid_relay_key" });
    expect(await runtime.message({ type: "managedRelayGet" })).toMatchObject({
      configurations: [configuration],
    });
  }
});
