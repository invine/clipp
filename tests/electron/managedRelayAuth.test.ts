import { deviceRecoveryReply } from "../fixtures/deviceRecoveryReply";
import { request } from "node:http";
jest.mock("electron", () => ({ shell: { openExternal: jest.fn() } }), {
  virtual: true,
});
jest.mock(
  "@multiformats/multiaddr",
  () => ({ multiaddr: (address: string) => ({ toString: () => address }) }),
  { virtual: true }
);
import { createElectronManagedRelayAuth } from "../../apps/electron/src/managedRelayAuth";
import { createElectronManagedRelayAdapter } from "../../apps/electron/src/managedRelayAdapter";
import { ManagedRelayController } from "../../packages/core/network/managedRelays";

const endpoint = "https://relay.example/v1/relay";

function fixture(secure = true, useFetch = false, tokenResponse?: unknown) {
  const data = new Map<string, string>();
  const opened: string[] = [];
  const posts: URLSearchParams[] = [];
  let clock = 1_000_000;
  let failSave = false;
  let failRead = false;
  let encryptionAvailable = secure;
  let online = true;
  let saveGate: Promise<void> | null = null;
  let releaseSave: (() => void) | null = null;
  let tokenGate: Promise<void> | null = null;
  let releaseToken: (() => void) | null = null;
  let enteredToken: (() => void) | undefined;
  let tokenStarted: Promise<void> | undefined;
  let tokenFailure: unknown;
  const reopen = () =>
    createElectronManagedRelayAuth({
      storage: {
        get: async (key) => {
          if (failRead) {
            failRead = false;
            throw new Error("read_failed");
          }
          return data.get(key) ?? null;
        },
        set: async (key, value) => {
          if (saveGate) await saveGate;
          if (failSave) {
            failSave = false;
            throw new Error("storage_failed");
          }
          data.set(key, value);
        },
        delete: async (key) => {
          data.delete(key);
        },
      },
      protection: {
        isEncryptionAvailable: () => encryptionAvailable,
        // Linux treats an unknown backend as memory-only even when encryption is available.
        getSelectedStorageBackend: () =>
          secure ? "gnome_libsecret" : "basic_text",
        encryptString: (value) => Buffer.from(`encrypted:${value}`),
        decryptString: (value) => {
          const text = value.toString();
          if (!text.startsWith("encrypted:")) throw new Error("unreadable");
          return text.slice("encrypted:".length);
        },
      },
      openExternal: async (url) => {
        opened.push(url);
      },
      isOnline: () => online,
      postToken: useFetch
        ? undefined
        : async (_url, params) => {
            if (tokenGate && params.get("grant_type") === "refresh_token") {
              enteredToken?.();
              await tokenGate;
            }
            posts.push(params);
            if (tokenFailure) throw tokenFailure;
            return (
              tokenResponse ?? {
                access_token: `access-${posts.length}`,
                refresh_token: `refresh-${posts.length}`,
                token_type: "Bearer",
                expires_in: 900,
              }
            );
          },
      now: () => clock,
    });
  return {
    auth: reopen(),
    reopen,
    data,
    opened,
    posts,
    failToken: (error: unknown) => {
      tokenFailure = error;
    },
    advance: (ms: number) => {
      clock += ms;
    },
    failNextSave: () => {
      failSave = true;
    },
    setOnline: (available: boolean) => {
      online = available;
    },
    setEncryptionAvailable: (available: boolean) => {
      encryptionAvailable = available;
    },
    failNextRead: () => {
      failRead = true;
    },
    holdSave: () => {
      saveGate = new Promise<void>((resolve) => {
        releaseSave = resolve;
      });
      return () => {
        releaseSave?.();
        saveGate = null;
      };
    },
    waitForRefreshRequest: () => tokenStarted,
    holdToken: () => {
      tokenStarted = new Promise<void>((resolve) => {
        enteredToken = resolve;
      });
      tokenGate = new Promise<void>((resolve) => {
        releaseToken = resolve;
      });
      return () => {
        releaseToken?.();
        tokenGate = null;
      };
    },
  };
}

async function callback(url: URL): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, (response) => {
      response.resume();
      response.on("end", () => resolve(response.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("Electron managed relay authorization", () => {
  it.each([
    "reply lost",
    "successor write failed",
    "grant revoked",
    "relay removed",
  ])(
    "resumes the original grant after restart when the %s",
    async (interruption) => {
      const { auth, reopen, data, opened, advance, failNextSave } = fixture(
        true,
        true
      );
      let committed = false;
      let exchanged: string | null = null;
      let deviceKey: string | null = null;
      let signalRecovery: () => void = () => {};
      const recovering = new Promise<void>((resolve) => {
        signalRecovery = resolve;
      });
      let releaseRecovery: () => void = () => {};
      const recoveryReply = new Promise<void>((resolve) => {
        releaseRecovery = resolve;
      });
      const rotated = {
        access_token: "access-for-original-grant",
        refresh_token: "successor-of-original-grant",
        token_type: "Bearer",
        expires_in: 900,
      };
      const fetchToken = jest
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (_url, request) => {
          if (request?.method === "GET")
            return Response.json({ login_grant_recovery: 2 });
          const form = new URLSearchParams(String(request?.body));
          if (form.get("grant_type") === "clipp_recover_login_grant") {
            expect(committed).toBe(true);
            expect(form.get("recovery_exchange_id")).toBe(exchanged);
            expect(form.has("refresh_token")).toBe(false);
            if (interruption === "grant revoked")
              return Response.json({ error: "invalid_grant" }, { status: 401 });
            if (interruption === "relay removed") {
              signalRecovery();
              await recoveryReply;
            }
            return Response.json(
              deviceRecoveryReply(deviceKey, exchanged, rotated)
            );
          }
          expect(committed).toBe(false);
          expect(form.get("grant_type")).toBe("refresh_token");
          expect(form.get("refresh_token")).toBe("original-refresh");
          expect(form.get("recovery_secret")).toHaveLength(43);
          expect(data.size).toBe(1);
          exchanged = form.get("recovery_exchange_id");
          deviceKey = form.get("recovery_device_key");
          expect(exchanged).toHaveLength(43);
          committed = true;
          if (interruption !== "successor write failed")
            throw new TypeError("private reply canary");
          failNextSave();
          return Response.json(rotated);
        });
      try {
        await auth.acceptTokens(endpoint, {
          access_token: "initial-access",
          refresh_token: "original-refresh",
          token_type: "Bearer",
          expires_in: 1,
        });
        advance(1_100);
        await expect(auth.accessToken(endpoint)).rejects.toMatchObject({
          requiresLogin: false,
          code:
            interruption === "successor write failed"
              ? "credential_storage_unavailable"
              : "refresh_outcome_pending",
        });
        expect(opened).toHaveLength(0);
        const restarted = reopen();
        if (interruption === "grant revoked") {
          await expect(restarted.accessToken(endpoint)).rejects.toMatchObject({
            requiresLogin: true,
            code: "relay_refused_refresh",
          });
          expect(data.size).toBe(0);
          expect(await reopen().accessToken(endpoint)).toBeNull();
          return;
        }
        if (interruption === "relay removed") {
          const attempt = restarted.accessToken(endpoint);
          await recovering;
          await restarted.erase(endpoint);
          releaseRecovery();
          expect(await attempt).toBeNull();
          expect(data.size).toBe(0);
          expect(await reopen().accessToken(endpoint)).toBeNull();
          return;
        }
        const tokens = await Promise.all([
          restarted.accessToken(endpoint),
          restarted.accessToken(endpoint),
        ]);
        expect(tokens).toEqual([rotated.access_token, rotated.access_token]);
        const posts = fetchToken.mock.calls.filter(
          ([, init]) => init?.method === "POST"
        );
        expect(posts).toHaveLength(2);
        expect(opened).toHaveLength(0);
      } finally {
        fetchToken.mockRestore();
      }
    }
  );

  it("enrolls a browser authorization once and recovers the same grant after an interrupted reply", async () => {
    const { auth, reopen, opened } = fixture(true, true);
    let enrollment: string | null = null;
    let deviceKey: string | null = null;
    const postTypes: string[] = [];
    const fetchToken = jest
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_url, request) => {
        if (request?.method === "GET")
          return Response.json({ login_grant_recovery: 2 });
        const form = new URLSearchParams(String(request?.body));
        const kind = form.get("grant_type") ?? "";
        postTypes.push(kind);
        if (kind === "authorization_code") {
          expect(enrollment).toBeNull();
          enrollment = form.get("recovery_exchange_id");
          deviceKey = form.get("recovery_device_key");
          expect(enrollment).toHaveLength(43);
          expect(form.get("code")).toBe("single-use-code");
          expect(form.get("recovery_secret")).toHaveLength(43);
          throw new Error("response lost");
        }
        expect(kind).toBe("clipp_recover_login_grant");
        expect(form.get("recovery_exchange_id")).toBe(enrollment);
        expect(form.has("code")).toBe(false);
        return Response.json(
          deviceRecoveryReply(deviceKey, enrollment, {
            access_token: "access-from-enrollment",
            refresh_token: "refresh-from-enrollment",
            token_type: "Bearer",
            expires_in: 900,
          })
        );
      });
    try {
      const login = auth.interactiveLogin(endpoint);
      const interrupted = expect(login).rejects.toMatchObject({
        code: "refresh_outcome_pending",
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      const authorization = new URL(opened[0]);
      const redirect = new URL(authorization.searchParams.get("redirect_uri")!);
      redirect.searchParams.set(
        "state",
        authorization.searchParams.get("state")!
      );
      redirect.searchParams.set("code", "single-use-code");
      expect(await callback(redirect)).toBe(200);
      await interrupted;
      expect(await reopen().accessToken(endpoint)).toBe(
        "access-from-enrollment"
      );
      expect(opened).toHaveLength(1);
      expect(postTypes).toEqual([
        "authorization_code",
        "clipp_recover_login_grant",
      ]);
    } finally {
      fetchToken.mockRestore();
    }
  });

  it.each([
    "temporary protection write failure",
    "memory-only protection backend",
  ])(
    "keeps an authorization code out of any unprotected record with a %s",
    async (scenario) => {
      const transient = scenario === "temporary protection write failure";
      const { auth, reopen, data, opened, failNextSave, advance } = fixture(
        transient,
        true
      );
      const posts: URLSearchParams[] = [];
      const fetchToken = jest
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (_url, request) => {
          if (request?.method === "GET")
            return Response.json({ login_grant_recovery: 2 });
          posts.push(new URLSearchParams(String(request?.body)));
          return Response.json({
            access_token: "memory-access",
            refresh_token: "memory-refresh",
            token_type: "Bearer",
            expires_in: 900,
          });
        });
      try {
        if (transient) failNextSave();
        const login = auth.interactiveLogin(endpoint);
        const finished = transient
          ? expect(login).rejects.toMatchObject({
              code: "credential_storage_unavailable",
            })
          : expect(login).resolves.toBeUndefined();
        await new Promise((resolve) => setTimeout(resolve, 10));
        const authorization = new URL(opened[0]);
        const redirect = new URL(
          authorization.searchParams.get("redirect_uri")!
        );
        redirect.searchParams.set(
          "state",
          authorization.searchParams.get("state")!
        );
        redirect.searchParams.set("code", "fresh-code");
        expect(await callback(redirect)).toBe(200);
        await finished;
        if (transient) {
          expect(posts).toHaveLength(0);
        } else {
          expect(await auth.accessToken(endpoint)).toBe("memory-access");
          advance(901_000);
          expect(await auth.accessToken(endpoint)).toBe("memory-access");
          expect(posts.map((form) => form.get("grant_type"))).toEqual([
            "authorization_code",
            "refresh_token",
          ]);
          expect(posts.some((form) => form.has("recovery_secret"))).toBe(false);
        }
        expect(data.size).toBe(0);
        expect(await reopen().accessToken(endpoint)).toBeNull();
        expect(opened).toHaveLength(1);
      } finally {
        fetchToken.mockRestore();
      }
    }
  );

  it("logs cached access and refresh failure without exposing credentials or raw errors", async () => {
    const debug = jest.spyOn(console, "debug").mockImplementation(() => {});
    try {
      const { auth, advance, failToken } = fixture();
      await auth.acceptTokens(endpoint, {
        access_token: "private-access",
        refresh_token: "private-refresh",
        token_type: "Bearer",
        expires_in: 900,
      });
      expect(await auth.accessToken(endpoint)).toBe("private-access");
      advance(900_000);
      failToken(new Error("private account and token canary"));
      await expect(auth.accessToken(endpoint)).rejects.toMatchObject({
        code: "refresh_outcome_unknown",
      });
      expect(debug.mock.calls).toEqual([
        [
          "relay.access_token",
          { phase: "cached", expiresAt: 1_900_000, at: 1_000_000 },
        ],
        ["relay.access_token", { phase: "refresh_started", at: 1_900_000 }],
        [
          "relay.access_token",
          {
            phase: "refresh_failed",
            reason: "token_exchange_failed",
            at: 1_900_000,
          },
        ],
      ]);
    } finally {
      debug.mockRestore();
    }
  });

  it("preserves native opaque credentials across storage and refresh", async () => {
    const { auth, data, posts, advance } = fixture();
    const access = "ory_at_case-sensitive.native";
    const refresh = "ory_rt_case-sensitive.native";
    await auth.acceptTokens(endpoint, {
      access_token: access,
      refresh_token: refresh,
      token_type: "bEaReR",
      expires_in: 900,
    });

    expect(await auth.accessToken(endpoint)).toBe(access);
    expect(Buffer.from([...data.values()][0], "base64").toString()).toBe(
      `encrypted:${refresh}`
    );

    advance(901_000);
    expect(await auth.accessToken(endpoint)).toBe("access-1");
    expect(posts[0].get("refresh_token")).toBe(refresh);
  });

  it("accepts native credentials after the registered browser callback", async () => {
    const access = "ory_at_login.NativeCase";
    const refresh = "ory_rt_login.NativeCase";
    const { auth, data, opened } = fixture(true, false, {
      access_token: access,
      refresh_token: refresh,
      token_type: "BEARER",
      expires_in: 900,
    });
    const login = auth.interactiveLogin(endpoint);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const authorize = new URL(opened[0]);
    const redirect = new URL(authorize.searchParams.get("redirect_uri")!);
    redirect.searchParams.set("state", authorize.searchParams.get("state")!);
    redirect.searchParams.set("code", "native-login-code");
    expect(await callback(redirect)).toBe(200);
    await login;

    expect(await auth.accessToken(endpoint)).toBe(access);
    expect(Buffer.from([...data.values()][0], "base64").toString()).toBe(
      `encrypted:${refresh}`
    );
  });

  it("renews successfully after six idle hours when DNS is available", async () => {
    const { auth, posts, advance } = fixture();
    await auth.acceptTokens(endpoint, {
      access_token: "access",
      refresh_token: "old-refresh",
      token_type: "Bearer",
      expires_in: 900,
    });
    advance(6 * 60 * 60 * 1_000);
    expect(await auth.accessToken(endpoint)).toBe("access-1");
    expect(posts[0].get("refresh_token")).toBe("old-refresh");
  });

  it.each([
    ["six idle hours", 900, 6 * 60 * 60 * 1_000, "ENOTFOUND"],
    ["an expired credential", 1, 1_100, "ENOTFOUND"],
    ["a temporary DNS failure", 1, 1_100, "EAI_AGAIN"],
  ])(
    "recovers from a DNS lookup failure after %s without signing in again",
    async (_scenario, expiresIn, idleMs, code) => {
      const { auth, data, posts, advance, failToken } = fixture();
      await auth.acceptTokens(endpoint, {
        access_token: "access",
        refresh_token: "old-refresh",
        token_type: "Bearer",
        expires_in: expiresIn,
      });
      advance(idleMs);
      failToken(
        Object.assign(new TypeError("fetch failed"), {
          cause: { code },
        })
      );
      await expect(auth.accessToken(endpoint)).rejects.toThrow(
        "dns_lookup_failed"
      );
      expect(auth.warning(endpoint)).not.toBe(
        "Credential renewal failed (dns_lookup_failed); sign in again."
      );
      expect(auth.warning(endpoint)).toMatch(/retrying automatically/);
      expect(data.size).toBe(1);
      failToken(undefined);
      advance(60_000);
      expect(await auth.accessToken(endpoint)).toBe("access-2");
      expect(posts[1].get("refresh_token")).toBe("old-refresh");
      expect(auth.warning(endpoint)).toBeUndefined();
    }
  );

  it("recovers through the default token HTTP client without exposing the DNS error text", async () => {
    const { auth, data, advance } = fixture(true, true);
    let attempted = false;
    const fetchToken = jest
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (_url, init) => {
        if (init?.method === "GET") return new Response(null, { status: 405 });
        if (!attempted) {
          attempted = true;
          throw Object.assign(new TypeError("fetch PRIVATE_TOKEN failed"), {
            cause: { code: "ENOTFOUND" },
          });
        }
        return Response.json({
          access_token: "new-access",
          refresh_token: "new-refresh",
          token_type: "Bearer",
          expires_in: 900,
        });
      });
    try {
      await auth.acceptTokens(endpoint, {
        access_token: "access",
        refresh_token: "old-refresh",
        token_type: "Bearer",
        expires_in: 1,
      });
      const stored = [...data.values()][0];
      advance(1_100);
      await expect(auth.accessToken(endpoint)).rejects.toThrow(
        /^dns_lookup_failed$/
      );
      expect(auth.warning(endpoint)).not.toContain("PRIVATE_TOKEN");
      expect([...data.values()]).toEqual([stored]);
      expect(await auth.accessToken(endpoint)).toBe("new-access");
      expect(fetchToken).toHaveBeenCalledTimes(4);
      for (const [url, init] of fetchToken.mock.calls) {
        expect(url).toBe("https://relay.example/oauth/token");
        expect(init?.redirect).toBe("manual");
        if (init?.method === "GET") {
          expect(init.body).toBeUndefined();
        } else {
          const form = new URLSearchParams(String(init?.body));
          expect(form.get("refresh_token")).toBe("old-refresh");
          expect(form.has("recovery_secret")).toBe(false);
        }
      }
    } finally {
      fetchToken.mockRestore();
    }
  });

  it("shares an in-flight DNS failure between concurrent renewal callers", async () => {
    const { auth, posts, holdToken, advance, failToken } = fixture();
    await auth.acceptTokens(endpoint, {
      access_token: "access",
      refresh_token: "old-refresh",
      token_type: "Bearer",
      expires_in: 1,
    });
    advance(1_100);
    const release = holdToken();
    failToken(
      Object.assign(new TypeError("fetch failed"), {
        cause: { code: "ENOTFOUND" },
      })
    );
    const first = auth.accessToken(endpoint);
    await Promise.resolve();
    const second = auth.accessToken(endpoint);
    const results = Promise.allSettled([first, second]);
    release();
    expect(await results).toEqual([
      { status: "rejected", reason: new Error("dns_lookup_failed") },
      { status: "rejected", reason: new Error("dns_lookup_failed") },
    ]);
    expect(posts).toHaveLength(1);
    failToken(undefined);
    expect(await auth.accessToken(endpoint)).toBe("access-2");
  });

  it("does not restore a DNS-failed credential after removal", async () => {
    const { auth, data, holdToken, advance, failToken } = fixture();
    await auth.acceptTokens(endpoint, {
      access_token: "access",
      refresh_token: "old-refresh",
      token_type: "Bearer",
      expires_in: 1,
    });
    advance(1_100);
    const release = holdToken();
    failToken(
      Object.assign(new TypeError("fetch failed"), {
        cause: { code: "ENOTFOUND" },
      })
    );
    const refreshing = auth.accessToken(endpoint);
    await Promise.resolve();
    await auth.erase(endpoint);
    release();
    expect(await refreshing).toBeNull();
    expect(data.size).toBe(0);
    expect(auth.warning(endpoint)).toBeUndefined();
    expect(await auth.accessToken(endpoint)).toBeNull();
  });

  it.each([
    [
      Object.assign(new Error("token_exchange_failed"), { httpStatus: 503 }),
      "HTTP 503",
    ],
    [
      Object.assign(new Error("invalid_credentials"), { httpStatus: 401 }),
      "HTTP 401",
    ],
    [
      Object.assign(new Error("PRIVATE_TOKEN"), { name: "TimeoutError" }),
      "network_timeout",
    ],
    [
      Object.assign(new Error("PRIVATE_TOKEN"), {
        cause: { code: "ECONNRESET" },
      }),
      "connection_reset",
    ],
    [new Error("PRIVATE_TOKEN"), "token_exchange_failed"],
  ])(
    "preserves the outcome reason without replaying the predecessor (%s)",
    async (error, reason) => {
      const { auth, data, posts, advance, failToken } = fixture();
      await auth.acceptTokens(endpoint, {
        access_token: "access",
        refresh_token: "old-refresh",
        token_type: "Bearer",
        expires_in: 1,
      });
      advance(1_100);
      failToken(error);
      await expect(auth.accessToken(endpoint)).rejects.toMatchObject({
        code:
          reason === "HTTP 401"
            ? "relay_refused_refresh"
            : "refresh_outcome_unknown",
      });
      expect(auth.warning(endpoint)).toBe(
        `Credential renewal failed (${reason}); sign in again.`
      );
      expect(auth.warning(endpoint)).not.toContain("PRIVATE_TOKEN");
      expect(data.size).toBe(0);
      await expect(auth.accessToken(endpoint)).rejects.toMatchObject({
        code:
          reason === "HTTP 401"
            ? "relay_refused_refresh"
            : "refresh_outcome_unknown",
      });
      expect(posts).toHaveLength(1);
    }
  );

  it.each(["connection loss", "session renewal"])(
    "automatically recovers through the Electron adapter after DNS fails during %s",
    async (trigger) => {
      jest.useFakeTimers();
      const { auth, data, opened, posts, advance, failToken } = fixture();
      const peer = "12D3KooWGVgpvsG4YReZDibWrpQvVVWxh2njEoR4dvrmHPp3tDex";
      const address = `/dns4/relay.example/tcp/443/wss/p2p/${peer}`;
      const connection = {
        verifiedPeerId: peer,
        close: jest.fn(async () => {}),
      };
      const host = {
        supportsAddress: () => true,
        dial: jest.fn(async () => connection),
        authenticate: jest.fn(async () => ({
          sessionExpiresAt: Date.now() + 60_000,
          renewAfterMillis: 40_000,
        })),
        reserve: async () => ({ release: async () => {} }),
        register: async () => {},
        unregister: async () => {},
        signedPeerRecord: async () => new Uint8Array(),
      };
      const adapter = createElectronManagedRelayAdapter({
        auth,
        host: () => host,
        onStateChange: () => {},
      });
      adapter.discover = async () => ({
        version: 1,
        relay: { peerId: peer, addresses: [address] },
        validUntil: Date.now() + 60_000,
      });
      const controller = new ManagedRelayController(adapter, () => 0);
      try {
        await auth.acceptTokens(endpoint, {
          access_token: "access",
          refresh_token: "old-refresh",
          token_type: "Bearer",
          expires_in: 900,
        });
        await controller.setConfigurations([
          {
            key: "relay",
            name: "Relay",
            kind: "managed",
            discoveryUrl: endpoint,
          },
        ]);
        expect(controller.states()[0].status).toBe("ready");
        advance(6 * 60 * 60 * 1_000);
        failToken(
          Object.assign(new TypeError("fetch failed"), {
            cause: { code: "ENOTFOUND" },
          })
        );
        if (trigger === "connection loss") {
          await controller.connectionLost("relay", connection);
          await jest.advanceTimersByTimeAsync(500);
          expect(controller.states()[0]).toMatchObject({
            status: "retrying",
            reason: "dns_lookup_failed",
          });
        } else {
          await controller.refreshSession("relay");
          expect(controller.states()[0]).toMatchObject({
            status: "ready",
            warning:
              "Renewal failed; retrying while the current session remains valid",
          });
          expect(connection.close).not.toHaveBeenCalled();
        }
        expect(data.size).toBe(1);
        failToken(undefined);
        await jest.advanceTimersByTimeAsync(1_000);
        expect(controller.states()[0].status).toBe("ready");
        expect(posts).toHaveLength(2);
        expect(host.authenticate).toHaveBeenLastCalledWith(
          connection,
          "access-2",
          expect.any(AbortSignal)
        );
        expect(opened).toHaveLength(0);
        expect(auth.warning(endpoint)).toBeUndefined();
      } finally {
        await controller.stop();
        jest.useRealTimers();
      }
    }
  );

  it("accepts only the initiating loopback callback and exchanges a fresh S256 code", async () => {
    const { auth, opened, posts, data } = fixture();
    const login = auth.interactiveLogin(endpoint);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const authorize = new URL(opened[0]);
    const redirect = new URL(authorize.searchParams.get("redirect_uri")!);
    expect(redirect.hostname).toBe("127.0.0.1");
    expect(redirect.pathname).toBe("/oauth/callback");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    const wrong = new URL(redirect);
    wrong.searchParams.set("state", "wrong");
    wrong.searchParams.set("code", "test-code");
    expect(await callback(wrong)).toBe(400);
    const valid = new URL(redirect);
    valid.searchParams.set("state", authorize.searchParams.get("state")!);
    valid.searchParams.set("code", "test-code");
    expect(await callback(valid)).toBe(200);
    await login;
    expect(posts[0].get("code")).toBe("test-code");
    expect(posts[0].get("redirect_uri")).toBe(redirect.href);
    expect(posts[0].get("code_verifier")).toHaveLength(43);
    expect(data.size).toBe(1);
    expect([...data.values()][0]).not.toContain("refresh-1");
    await expect(callback(valid)).rejects.toThrow();
  });

  it.each([false, true])(
    "does not let an older refresh overwrite a newer interactive login (DNS failure: %s)",
    async (dnsFailure) => {
      const {
        auth,
        opened,
        data,
        posts,
        advance,
        holdToken,
        failToken,
        waitForRefreshRequest,
      } = fixture();
      await auth.acceptTokens(endpoint, {
        access_token: "old-access",
        refresh_token: "old-refresh",
        token_type: "Bearer",
        expires_in: 1,
      });
      advance(1_100);
      const releaseRefresh = holdToken();
      const refresh = auth.accessToken(endpoint);
      await waitForRefreshRequest();
      const login = auth.interactiveLogin(endpoint);
      await new Promise((resolve) => setTimeout(resolve, 10));
      const authorize = new URL(opened[0]);
      const redirect = new URL(authorize.searchParams.get("redirect_uri")!);
      redirect.searchParams.set("state", authorize.searchParams.get("state")!);
      redirect.searchParams.set("code", "new-account");
      expect(await callback(redirect)).toBe(200);
      await login;
      expect(await auth.accessToken(endpoint)).toBe("access-1");
      if (dnsFailure)
        failToken(
          Object.assign(new TypeError("fetch failed"), {
            cause: { code: "ENOTFOUND" },
          })
        );
      releaseRefresh();
      await refresh;
      expect(await auth.accessToken(endpoint)).toBe("access-1");
      expect(auth.warning(endpoint)).toBeUndefined();
      expect(Buffer.from([...data.values()][0], "base64").toString()).toBe(
        "encrypted:refresh-1"
      );
      expect(posts.map((params) => params.get("grant_type"))).toEqual([
        "authorization_code",
        "refresh_token",
      ]);
    }
  );

  it("keeps credentials in memory when OS protection is unavailable", async () => {
    const { auth, data } = fixture(false);
    await auth.acceptTokens(endpoint, {
      access_token: "access",
      refresh_token: "refresh",
      token_type: "Bearer",
      expires_in: 900,
    });
    expect(data.size).toBe(0);
    expect(auth.warning(endpoint)).toMatch(/restart/i);
    expect(await auth.accessToken(endpoint)).toBe("access");
  });

  it("uses only the new refresh credential after a successful rotation whose save fails", async () => {
    const { auth, data, posts, advance, failNextSave } = fixture();
    await auth.acceptTokens(endpoint, {
      access_token: "access",
      refresh_token: "old-refresh",
      token_type: "Bearer",
      expires_in: 1,
    });
    const stored = [...data.values()][0];
    failNextSave();
    advance(1_100);
    expect(await auth.accessToken(endpoint)).toBe("access-1");
    expect(posts[0].get("refresh_token")).toBe("old-refresh");
    expect(auth.warning(endpoint)).toMatch(/restart/i);
    expect([...data.values()][0]).not.toBe(stored);
    expect(data.size).toBe(0);
  });

  it("requires sign-in for corrupt ciphertext when the protection backend is working", async () => {
    const { auth, data, posts } = fixture();
    data.set(
      `managedRelayRefresh:${encodeURIComponent(endpoint)}`,
      Buffer.from("corrupt but valid base64").toString("base64")
    );
    await expect(auth.accessToken(endpoint)).rejects.toMatchObject({
      code: "credential_lost",
      requiresLogin: true,
    });
    expect(data.size).toBe(0);
    expect(posts).toHaveLength(0);
  });

  it("erases unreadable saved credentials and requires login", async () => {
    const { auth, data } = fixture();
    data.set(
      `managedRelayRefresh:${encodeURIComponent(endpoint)}`,
      "not-a-valid-ciphertext"
    );
    await expect(auth.accessToken(endpoint)).rejects.toMatchObject({
      code: "credential_lost",
    });
    expect(data.size).toBe(0);
    expect(auth.warning(endpoint)).toMatch(/sign in again/i);
  });

  it("cancels an unfinished browser authorization and closes its listener", async () => {
    const { auth, opened } = fixture();
    const login = auth.interactiveLogin(endpoint);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const redirect = new URL(
      new URL(opened[0]).searchParams.get("redirect_uri")!
    );
    auth.cancelAll();
    await expect(login).rejects.toThrow(/cancelled/i);
    await expect(callback(redirect)).rejects.toThrow();
  });

  it("erasure wins against a credential save already in progress", async () => {
    const { auth, data, holdSave } = fixture();
    const release = holdSave();
    const saving = auth.acceptTokens(endpoint, {
      access_token: "access",
      refresh_token: "refresh",
      token_type: "Bearer",
      expires_in: 900,
    });
    await Promise.resolve();
    const erasing = auth.erase(endpoint);
    release();
    await Promise.all([saving, erasing]);
    expect(data.size).toBe(0);
    expect(await auth.accessToken(endpoint)).toBeNull();
  });

  it("erasure wins against a refresh response already in flight", async () => {
    const { auth, data, advance, holdToken } = fixture();
    await auth.acceptTokens(endpoint, {
      access_token: "access",
      refresh_token: "old-refresh",
      token_type: "Bearer",
      expires_in: 1,
    });
    advance(1_100);
    const release = holdToken();
    const refreshing = auth.accessToken(endpoint);
    await Promise.resolve();
    const erasing = auth.erase(endpoint);
    release();
    await erasing;
    expect(await refreshing).toBeNull();
    expect(data.size).toBe(0);
  });

  it("does not send or discard an expired credential while the computer is offline", async () => {
    const { auth, data, posts, advance, setOnline } = fixture();
    await auth.acceptTokens(endpoint, {
      access_token: "access",
      refresh_token: "refresh-old",
      token_type: "Bearer",
      expires_in: 1,
    });
    const stored = [...data.values()][0];
    advance(6 * 60 * 60 * 1_000);
    setOnline(false);
    await expect(auth.accessToken(endpoint)).rejects.toMatchObject({
      code: "offline",
    });
    expect(posts).toHaveLength(0);
    expect([...data.values()]).toEqual([stored]);
    setOnline(true);
    await expect(auth.accessToken(endpoint)).resolves.toBe("access-1");
    expect(posts[0].get("refresh_token")).toBe("refresh-old");
  });

  it("keeps a protected refresh credential while the OS credential store is temporarily locked", async () => {
    const { auth, data, posts, setEncryptionAvailable } = fixture();
    const key = `managedRelayRefresh:${encodeURIComponent(endpoint)}`;
    const stored = Buffer.from("encrypted:refresh-old").toString("base64");
    data.set(key, stored);
    setEncryptionAvailable(false);
    await expect(auth.accessToken(endpoint)).rejects.toMatchObject({
      code: "credential_storage_unavailable",
    });
    expect(data.get(key)).toBe(stored);
    expect(posts).toHaveLength(0);
    setEncryptionAvailable(true);
    expect(await auth.accessToken(endpoint)).toBe("access-1");
  });

  it("retries a transient credential read failure instead of treating it as no credential", async () => {
    const { auth, data, posts, failNextRead } = fixture();
    const refresh = "ory_rt_reloaded.PreserveThisCase";
    data.set(
      `managedRelayRefresh:${encodeURIComponent(endpoint)}`,
      Buffer.from(`encrypted:${refresh}`).toString("base64")
    );
    failNextRead();
    await expect(auth.accessToken(endpoint)).rejects.toMatchObject({
      code: "credential_storage_unavailable",
    });
    expect(await auth.accessToken(endpoint)).toBe("access-1");
    expect(posts[0].get("refresh_token")).toBe(refresh);
  });

  it("settles a denied callback immediately without exchanging a code", async () => {
    const { auth, opened, posts } = fixture();
    const login = auth.interactiveLogin(endpoint);
    const deniedLogin = expect(login).rejects.toThrow(/access_denied/);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const authorize = new URL(opened[0]);
    const denied = new URL(authorize.searchParams.get("redirect_uri")!);
    denied.searchParams.set("state", authorize.searchParams.get("state")!);
    denied.searchParams.set("error", "access_denied");
    expect(await callback(denied)).toBe(200);
    await deniedLogin;
    expect(posts).toHaveLength(0);
    expect(auth.warning(endpoint)).toMatch(/account/i);
    await expect(callback(denied)).rejects.toThrow();
  });
});
