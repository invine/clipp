import { generateKeyPair } from "@libp2p/crypto/keys";
import { registerHooks } from "node:module";
import { setConsoleLogLevel } from "../../../packages/core/logger.js";
import { createLibp2pMessagingTransport } from "../../../packages/core/network/engine.js";

import { readRelayFixture, runRelayProbe } from "./relay-probe.js";

setConsoleLogLevel("error");

const androidBinding = "@node-datachannel/android-arm64";
const redirect =
  process.platform === "android"
    ? registerHooks({
        resolve(specifier, context, nextResolve) {
          if (specifier === androidBinding) {
            return {
              url: new URL("./android-datachannel.cjs", import.meta.url).href,
              shortCircuit: true,
            };
          }
          return nextResolve(specifier, context);
        },
      })
    : undefined;

async function createProbeTransport() {
  return createLibp2pMessagingTransport({
    privateKey: await generateKeyPair("Ed25519"),
    relayAddresses: [],
    dialTimeoutMs: 8_000,
    enableMdns: false,
    enableRendezvous: false,
    enableWebSocketListener: false,
    nativeListenInterface: "127.0.0.1",
  });
}

async function runProbe() {
  const listener = await createProbeTransport();
  const dialer = await createProbeTransport();
  try {
    await listener.start();
    const target = listener
      .getSelfMultiaddrs()
      .find((addr) => addr.includes("/webrtc-direct/"));
    if (!target) throw new Error("WebRTC Direct listener did not start");
    await listener.getSignedPeerRecord();
    await dialer.start();
    await dialer.connect(target);
    if (
      !dialer
        .getPeerConnectionInfo()
        .some((peer) =>
          peer.addrs.some((addr) => addr.includes("/webrtc-direct"))
        )
    ) {
      throw new Error("WebRTC Direct was not negotiated");
    }
  } finally {
    await Promise.all([dialer.stop(), listener.stop()]);
  }
}

try {
  try {
    await import("@libp2p/webrtc");
  } catch {
    process.exitCode = 15;
  }
  if (process.exitCode === undefined) {
    try {
      const fixture = await readRelayFixture();
      if (fixture) {
        process.exitCode = await runRelayProbe(fixture);
      } else {
        await runProbe();
        console.log("shared-engine-webrtc-direct-connected");
      }
    } catch {
      process.exitCode = 16;
    }
  }
} finally {
  redirect?.deregister();
}
