jest.mock(
  "@multiformats/multiaddr",
  () => ({ multiaddr: (value: string) => ({ toString: () => value }) }),
  { virtual: true }
);

import { setTroubleshootingLogSink } from "../../../packages/core/logger";
import {
  lookupRendezvousPeer,
  registerOnRendezvous,
} from "../../../packages/core/network/rendezvous";
import { createTroubleshootingLogStore } from "../../../packages/core/runtime/troubleshootingLogs";

describe("Clipp exact rendezvous protocol", () => {
  it.each([
    ['{"ok":true}', "no_record"],
    ['{"ok":false,"code":"authentication_failed"}', "failed"],
    [
      '{"ok":true,"record":{"peer":"different-peer","signedPeerRecord":[1]}}',
      "failed",
    ],
    ["not JSON", "failed"],
  ])(
    "reports lookup reply %s as %s without changing its empty result",
    async (raw, outcome) => {
      const stream = {
        send: jest.fn(() => true),
        close: jest.fn(async () => {}),
        async *[Symbol.asyncIterator]() {
          yield new TextEncoder().encode(raw);
        },
      };
      const node = { dialProtocol: jest.fn(async () => stream) };
      const logs = createTroubleshootingLogStore({
        runtime: "electron",
        version: "1.2.3",
        sources: ["main"],
        persistence: { read: async () => undefined, write: async () => {} },
      });
      const detach = setTroubleshootingLogSink((event) =>
        logs.append("main", [event])
      );
      try {
        await expect(
          lookupRendezvousPeer(node, "/p2p/relay", "clipp", "target-peer")
        ).resolves.toEqual([]);
        const report = await logs.exportReport();
        const level = outcome === "failed" ? "WARN" : "INFO";
        expect(report).toMatch(
          new RegExp(
            `\\[${level}\\] main .* Rendezvous exact lookup .*"networkOutcome":"${outcome}"`
          )
        );
        expect(report).not.toContain("target-peer");
      } finally {
        detach();
      }
    }
  );

  it("registers Signed Peer Records on the namespaced protocol", async () => {
    const response = new TextEncoder().encode(JSON.stringify({ ok: true }));
    const stream = {
      send: jest.fn(() => true),
      close: jest.fn(async () => {}),
      async *[Symbol.asyncIterator]() {
        yield response;
      },
    };
    const node = { dialProtocol: jest.fn(async () => stream) };

    await expect(
      registerOnRendezvous(node, "/p2p/relay", "clipp", Uint8Array.of(1, 2, 3))
    ).resolves.toBe(true);

    expect(node.dialProtocol).toHaveBeenCalledWith(
      expect.anything(),
      "/clipp/rendezvous/1.0.0",
      undefined
    );
  });
});
