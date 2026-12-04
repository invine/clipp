import { deviceRecoveryReply } from "../fixtures/deviceRecoveryReply";
jest.mock(
  "@multiformats/multiaddr",
  () => ({ multiaddr: (address: string) => ({ toString: () => address }) }),
  { virtual: true }
);

import {
  AndroidManagedRelayAuth,
  ANDROID_RELAY_REDIRECT,
} from "../../apps/android/src/managedRelayAuth";
import { performRelayAction } from "../../packages/core/network/relayActions";
import { createUiSession } from "../../packages/ui/src/uiSession";
import { createIdentityBoundWorkFence } from "../../packages/core/runtime/identityInitialization";
import { RelayAccessError } from "../../packages/core/network/managedRelayTokens";

const endpoint = "https://relay.example/v1/relay";

function bridge() {
  const saved = new Map<string, string>();
  return {
    saved,
    readCredential: jest.fn(async (url: string) => saved.get(url) ?? null),
    writeCredential: jest.fn(async (url: string, value: string) => {
      saved.set(url, value);
    }),
    eraseCredential: jest.fn(async (url: string) => {
      saved.delete(url);
    }),
    openBrowser: jest.fn(async (_url: string) => undefined),
  };
}

function tokens(
  access = "access-new",
  refresh = "refresh-new",
  tokenType = "Bearer"
) {
  return new Response(
    JSON.stringify({
      access_token: access,
      token_type: tokenType,
      expires_in: 900,
      refresh_token: refresh,
    }),
    { status: 200 }
  );
}

function nativeReply(response = tokens()) {
  return response.text().then((body) => ({ status: response.status, body }));
}

function supportingBridge() {
  return {
    ...bridge(),
    getTokenCapability: jest
      .fn()
      .mockResolvedValue({ status: 200, body: '{"login_grant_recovery":2}' }),
    postToken: jest.fn<
      Promise<{ status: number; body: string }>,
      [string, string]
    >(),
  };
}

describe("Android managed relay authorization", () => {
  it("recovers a committed refresh after the Android owner is recreated", async () => {
    const native = supportingBridge();
    native.saved.set(endpoint, "refresh-old");
    let exchangeId: string | null = null;
    let deviceKey: string | null = null;
    native.postToken.mockImplementation(async (_url, body) => {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") === "refresh_token") {
        expect(form.get("refresh_token")).toBe("refresh-old");
        exchangeId = form.get("recovery_exchange_id");
        deviceKey = form.get("recovery_device_key");
        expect(exchangeId).toMatch(/^[\w-]{43}$/);
        expect(native.saved.get(endpoint)).toContain(exchangeId);
        throw new Error("relay_http_failed");
      }
      expect(form.get("grant_type")).toBe("clipp_recover_login_grant");
      expect(form.get("recovery_exchange_id")).toBe(exchangeId);
      expect(form.get("recovery_proof")).toMatch(/^[\w-]{43}$/);
      expect(form.has("refresh_token")).toBe(false);
      const plain = await tokens().json();
      return nativeReply(
        Response.json(deviceRecoveryReply(deviceKey, exchangeId, plain))
      );
    });
    const { signal } = new AbortController();
    const original = new AndroidManagedRelayAuth(native);
    await expect(original.accessToken(endpoint, signal)).rejects.toMatchObject({
      code: "refresh_outcome_pending",
    });
    const reopened = new AndroidManagedRelayAuth(native);
    const originalOnline = Object.getOwnPropertyDescriptor(navigator, "onLine");
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: false,
    });
    try {
      await expect(
        reopened.accessToken(endpoint, signal)
      ).rejects.toMatchObject({ code: "refresh_outcome_pending" });
      expect(native.postToken).toHaveBeenCalledTimes(1);
    } finally {
      if (originalOnline)
        Object.defineProperty(navigator, "onLine", originalOnline);
      else Reflect.deleteProperty(navigator, "onLine");
    }
    await expect(reopened.accessToken(endpoint, signal)).resolves.toBe(
      "access-new"
    );
    expect(native.postToken).toHaveBeenCalledTimes(2);
    expect(native.saved.get(endpoint)).toContain("refresh-new");
    expect(native.saved.get(endpoint)).not.toContain("access-new");
    expect(native.openBrowser).not.toHaveBeenCalled();
  });

  it("resumes an interrupted enrollment after a committed successor cannot be saved", async () => {
    const native = supportingBridge();
    native.writeCredential
      .mockImplementationOnce(async (url, value) => {
        native.saved.set(url, value);
      })
      .mockRejectedValueOnce(new Error("private storage failure"));
    let deviceKey: string | null = null;
    let exchangeId: string | null = null;
    native.postToken.mockImplementation(async (_url, body) => {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") === "authorization_code") {
        expect(form.get("code")).toBe("native-code");
        deviceKey = form.get("recovery_device_key");
        exchangeId = form.get("recovery_exchange_id");
        expect(native.saved.get(endpoint)).toContain(
          form.get("recovery_exchange_id")
        );
        expect(native.saved.get(endpoint)).toContain("native-code");
      } else {
        expect(form.get("grant_type")).toBe("clipp_recover_login_grant");
        expect(form.has("code")).toBe(false);
        const plain = await tokens(
          "accepted-access",
          "enrolled-successor"
        ).json();
        return nativeReply(
          Response.json(deviceRecoveryReply(deviceKey, exchangeId, plain))
        );
      }
      return nativeReply(tokens("accepted-access", "enrolled-successor"));
    });
    const owner = new AndroidManagedRelayAuth(native);
    const login = owner.login(endpoint);
    const rejected = expect(login).rejects.toMatchObject({
      code: "refresh_outcome_pending",
    });
    while (native.openBrowser.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const state = new URL(native.openBrowser.mock.calls[0][0]).searchParams.get(
      "state"
    );
    await expect(
      owner.acceptCallback(
        `${ANDROID_RELAY_REDIRECT}?code=native-code&state=${state}`
      )
    ).resolves.toBe(true);
    await rejected;
    expect(native.saved.get(endpoint)).not.toContain("enrolled-successor");
    await expect(
      new AndroidManagedRelayAuth(native).accessToken(
        endpoint,
        new AbortController().signal
      )
    ).resolves.toBe("accepted-access");
    expect(native.saved.get(endpoint)).toContain("enrolled-successor");
    expect(native.saved.get(endpoint)).not.toContain("native-code");
    expect(native.openBrowser).toHaveBeenCalledTimes(1);
  });

  it("keeps an unsent enrollment ready to resume without opening another browser", async () => {
    const native = supportingBridge();
    native.postToken
      .mockRejectedValueOnce(new Error("relay_request_not_sent"))
      .mockResolvedValueOnce({
        status: 404,
        body: '{"error":"exchange_not_found"}',
      })
      .mockImplementationOnce(() => nativeReply());
    const owner = new AndroidManagedRelayAuth(native);
    const login = owner.login(endpoint);
    const rejected = expect(login).rejects.toMatchObject({
      code: "refresh_not_sent",
      canResumeLoginGrantExchange: true,
    });
    while (native.openBrowser.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const state = new URL(native.openBrowser.mock.calls[0][0]).searchParams.get(
      "state"
    );
    await owner.acceptCallback(
      `${ANDROID_RELAY_REDIRECT}?code=native-code&state=${state}`
    );
    await rejected;

    await expect(
      owner.accessToken(endpoint, new AbortController().signal)
    ).resolves.toBe("access-new");
    const [initial, recovery, resumed] = native.postToken.mock.calls.map(
      ([, body]) => new URLSearchParams(body)
    );
    expect(recovery.get("grant_type")).toBe("clipp_recover_login_grant");
    expect(resumed.toString()).toBe(initial.toString());
    expect(native.openBrowser).toHaveBeenCalledTimes(1);
  });

  it("retains the predecessor and sends no form when protected preparation is unavailable", async () => {
    const native = supportingBridge();
    native.saved.set(endpoint, "refresh-old");
    native.writeCredential.mockRejectedValueOnce(
      new Error("temporary keystore failure")
    );
    native.postToken.mockImplementation(() => nativeReply());
    const owner = new AndroidManagedRelayAuth(native);
    const { signal } = new AbortController();
    await expect(owner.accessToken(endpoint, signal)).rejects.toMatchObject({
      code: "credential_storage_unavailable",
    });
    expect(native.postToken).not.toHaveBeenCalled();
    expect(native.saved.get(endpoint)).toBe("refresh-old");
    await expect(owner.accessToken(endpoint, signal)).resolves.toBe(
      "access-new"
    );
    expect(native.postToken).toHaveBeenCalledTimes(1);
  });

  it("retires a pending credential on definitive relay refusal after a restart", async () => {
    const native = supportingBridge();
    native.saved.set(endpoint, "refresh-old");
    native.postToken
      .mockRejectedValueOnce(new Error("relay_http_failed"))
      .mockResolvedValueOnce({
        status: 401,
        body: '{"error":"invalid_grant"}',
      });
    const { signal } = new AbortController();
    await expect(
      new AndroidManagedRelayAuth(native).accessToken(endpoint, signal)
    ).rejects.toMatchObject({ code: "refresh_outcome_pending" });
    const reopened = new AndroidManagedRelayAuth(native);
    const refusal = { code: "relay_refused_refresh", requiresLogin: true };
    await expect(reopened.accessToken(endpoint, signal)).rejects.toMatchObject(
      refusal
    );
    await expect(reopened.accessToken(endpoint, signal)).rejects.toMatchObject(
      refusal
    );
    expect(native.postToken).toHaveBeenCalledTimes(2);
    expect(native.saved.has(endpoint)).toBe(false);
  });

  it("keeps the legacy form and protected token on an older relay", async () => {
    const native = supportingBridge();
    native.saved.set(endpoint, "refresh-old");
    native.getTokenCapability.mockResolvedValue({ status: 405, body: "" });
    native.postToken.mockImplementation(async (_url, body) => {
      expect(Object.fromEntries(new URLSearchParams(body))).toEqual({
        client_id: "android",
        grant_type: "refresh_token",
        refresh_token: "refresh-old",
      });
      return nativeReply();
    });
    await expect(
      new AndroidManagedRelayAuth(native).accessToken(
        endpoint,
        new AbortController().signal
      )
    ).resolves.toBe("access-new");
    expect(native.saved.get(endpoint)).toBe("refresh-new");
  });

  it("shares a prepared flight and cannot restore its record after removal", async () => {
    const native = supportingBridge();
    native.saved.set(endpoint, "refresh-old");
    let release!: (reply: { status: number; body: string }) => void;
    native.postToken.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        })
    );
    const owner = new AndroidManagedRelayAuth(native);
    const { signal } = new AbortController();
    const refresh = owner.accessToken(endpoint, signal);
    const joined = owner.accessToken(endpoint, signal);
    while (!release) await new Promise((resolve) => setTimeout(resolve, 0));
    const removed = owner.erase(endpoint);
    await expect(owner.accessToken(endpoint, signal)).rejects.toMatchObject({
      code: "refresh_not_sent",
    });
    release(await nativeReply());
    await expect(Promise.all([refresh, joined])).resolves.toEqual([null, null]);
    await removed;
    expect(native.postToken).toHaveBeenCalledTimes(1);
    expect(native.saved.has(endpoint)).toBe(false);
  });

  it("logs refresh and cache decisions without exposing credentials or native errors", async () => {
    const debug = jest.spyOn(console, "debug").mockImplementation(() => {});
    try {
      let now = 1_000_000;
      const native = bridge();
      native.saved.set(endpoint, "old-refresh");
      const fetcher = jest
        .fn()
        .mockResolvedValueOnce(tokens())
        .mockRejectedValueOnce(new Error("private account and token canary"));
      const auth = new AndroidManagedRelayAuth(native, fetcher, () => now);
      const { signal } = new AbortController();

      expect(await auth.accessToken(endpoint, signal)).toBe("access-new");
      expect(await auth.accessToken(endpoint, signal)).toBe("access-new");
      now = 1_900_000;
      await expect(auth.accessToken(endpoint, signal)).rejects.toThrow();
      expect(debug.mock.calls).toEqual([
        ["relay.access_token", { phase: "refresh_started", at: 1_000_000 }],
        ["relay.access_token", { phase: "refresh_succeeded", at: 1_000_000 }],
        [
          "relay.access_token",
          { phase: "cached", expiresAt: 1_900_000, at: 1_000_000 },
        ],
        ["relay.access_token", { phase: "refresh_started", at: 1_900_000 }],
        [
          "relay.access_token",
          {
            phase: "refresh_failed",
            reason: "unexpected_failure",
            at: 1_900_000,
          },
        ],
      ]);
    } finally {
      debug.mockRestore();
    }
  });

  it("keeps native token bytes through login, protected reload, refresh, and relay use", async () => {
    const native = bridge();
    const requests: URLSearchParams[] = [];
    const loginAuth = new AndroidManagedRelayAuth(
      native,
      jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(new URLSearchParams(String(init?.body)));
        return tokens("ory_at_Login.CaSe", "ory_rt_Login.KeEp", "bEaReR");
      })
    );
    const login = loginAuth.login(endpoint);
    while (native.openBrowser.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const state = new URL(native.openBrowser.mock.calls[0][0]).searchParams.get(
      "state"
    )!;
    expect(
      await loginAuth.acceptCallback(
        `${ANDROID_RELAY_REDIRECT}?code=native&state=${state}`
      )
    ).toBe(true);
    await login;
    expect(native.saved.get(endpoint)).toBe("ory_rt_Login.KeEp");

    const refreshAuth = new AndroidManagedRelayAuth(
      native,
      jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(new URLSearchParams(String(init?.body)));
        return tokens("ory_at_Refresh.CaSe", "ory_rt_Refresh.KeEp", "BEARER");
      })
    );
    expect(
      await refreshAuth.accessToken(endpoint, new AbortController().signal)
    ).toBe("ory_at_Refresh.CaSe");
    expect(requests[0].get("code")).toBe("native");
    expect(requests[1].get("refresh_token")).toBe("ory_rt_Login.KeEp");
    expect(native.saved.get(endpoint)).toBe("ory_rt_Refresh.KeEp");
  });

  it("does not store malformed or oversized token responses", async () => {
    for (const body of ["not-json", "x".repeat(16_385)]) {
      const native = bridge();
      native.saved.set(endpoint, "refresh-old");
      const auth = new AndroidManagedRelayAuth(
        native,
        jest.fn(async () => new Response(body, { status: 200 }))
      );

      await expect(
        auth.accessToken(endpoint, new AbortController().signal)
      ).rejects.toThrow();
      expect(native.eraseCredential).toHaveBeenCalledWith(endpoint);
      expect(native.saved.has(endpoint)).toBe(false);
      expect(native.writeCredential).not.toHaveBeenCalled();
    }
  });

  it("rejects wrong state, redirect, duplicate and late callbacks without exchanging a code", async () => {
    const native = bridge();
    const fetcher = jest.fn(async (_input: RequestInfo | URL) => tokens());
    const auth = new AndroidManagedRelayAuth(native, fetcher);
    const login = auth.login(endpoint);
    while (native.openBrowser.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const url = new URL(native.openBrowser.mock.calls[0][0]);
    const state = url.searchParams.get("state")!;
    expect(url.searchParams.get("redirect_uri")).toBe(ANDROID_RELAY_REDIRECT);
    await expect(
      auth.acceptCallback(`${ANDROID_RELAY_REDIRECT}?code=abc&state=wrong`)
    ).resolves.toBe(false);
    await expect(
      auth.acceptCallback(
        `clipp-relay://wrong/callback?code=abc&state=${state}`
      )
    ).resolves.toBe(false);
    await expect(
      auth.acceptCallback(
        `${ANDROID_RELAY_REDIRECT}?code=abc&code=def&state=${state}`
      )
    ).resolves.toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(
      await auth.acceptCallback(
        `${ANDROID_RELAY_REDIRECT}?code=abc&state=${state}`
      )
    ).toBe(true);
    await login;
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(
      await auth.acceptCallback(
        `${ANDROID_RELAY_REDIRECT}?code=abc&state=${state}`
      )
    ).toBe(false);
  });

  it("retains a credential when its protected store is temporarily unavailable", async () => {
    const native = bridge();
    native.saved.set(endpoint, "refresh-old");
    native.readCredential.mockRejectedValueOnce(
      new Error("credential_read_failed")
    );
    const request = jest.fn(async () => tokens());
    const auth = new AndroidManagedRelayAuth(native, request);
    const { signal } = new AbortController();

    await expect(auth.accessToken(endpoint, signal)).rejects.toMatchObject({
      code: "credential_storage_unavailable",
    });
    expect(native.saved.get(endpoint)).toBe("refresh-old");
    expect(request).not.toHaveBeenCalled();
    await expect(auth.accessToken(endpoint, signal)).resolves.toBe(
      "access-new"
    );
  });

  it("surfaces a permanently lost protected record without retrying a token request", async () => {
    const native = bridge();
    native.readCredential.mockRejectedValueOnce(
      new RelayAccessError("credential_lost")
    );
    const request = jest.fn(async () => tokens());
    const auth = new AndroidManagedRelayAuth(native, request);
    const { signal } = new AbortController();
    await expect(auth.accessToken(endpoint, signal)).rejects.toMatchObject({
      code: "credential_lost",
      requiresLogin: true,
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("retries with the same credential after the native transport confirms no form was sent", async () => {
    const native = bridge();
    native.saved.set(endpoint, "refresh-old");
    const postToken = jest
      .fn(async () => {
        const response = tokens();
        return { status: response.status, body: await response.text() };
      })
      .mockRejectedValueOnce(new Error("relay_request_not_sent"));
    const auth = new AndroidManagedRelayAuth({ ...native, postToken });
    const { signal } = new AbortController();

    await expect(auth.accessToken(endpoint, signal)).rejects.toMatchObject({
      code: "refresh_not_sent",
    });
    expect(native.saved.get(endpoint)).toBe("refresh-old");
    await expect(auth.accessToken(endpoint, signal)).resolves.toBe(
      "access-new"
    );
    expect(postToken).toHaveBeenLastCalledWith(
      endpoint,
      expect.stringContaining("refresh_token=refresh-old")
    );
  });

  it("uses endpoint-scoped refresh and erases the old credential before rotation", async () => {
    const native = bridge();
    native.saved.set(endpoint, "refresh-old");
    const fetcher = jest.fn(async (_input: RequestInfo | URL) => tokens());
    const auth = new AndroidManagedRelayAuth(native, fetcher);
    const [a, b] = await Promise.all([
      auth.accessToken(endpoint, new AbortController().signal),
      auth.accessToken(endpoint, new AbortController().signal),
    ]);
    expect([a, b]).toEqual(["access-new", "access-new"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(native.eraseCredential).toHaveBeenCalledWith(endpoint);
    expect(native.saved.get(endpoint)).toBe("refresh-new");
    expect(String(fetcher.mock.calls[0][0])).toBe(
      "https://relay.example/oauth/token"
    );
  });

  it("keeps an explicit login when an older refresh response arrives later", async () => {
    const native = bridge();
    native.saved.set(endpoint, "refresh-old");
    let finishRefresh!: (response: Response) => void;
    const fetcher = jest.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const grant = new URLSearchParams(String(init?.body)).get("grant_type");
        if (grant === "refresh_token")
          return new Promise<Response>((resolve) => {
            finishRefresh = resolve;
          });
        return tokens("login-access", "login-refresh");
      }
    );
    const auth = new AndroidManagedRelayAuth(native, fetcher);
    const refreshing = auth.accessToken(endpoint, new AbortController().signal);
    while (!finishRefresh)
      await new Promise((resolve) => setTimeout(resolve, 0));

    const login = auth.login(endpoint);
    while (native.openBrowser.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const state = new URL(native.openBrowser.mock.calls[0][0]).searchParams.get(
      "state"
    )!;
    expect(
      await auth.acceptCallback(
        `${ANDROID_RELAY_REDIRECT}?code=fresh&state=${state}`
      )
    ).toBe(true);
    await login;
    expect(native.saved.get(endpoint)).toBe("login-refresh");

    finishRefresh(tokens("stale-access", "stale-refresh"));
    await refreshing;
    expect(native.saved.get(endpoint)).toBe("login-refresh");
    expect(await auth.accessToken(endpoint, new AbortController().signal)).toBe(
      "login-access"
    );
  });

  it("does not let an older encrypted save finish after the new login save", async () => {
    const native = bridge();
    native.saved.set(endpoint, "refresh-old");
    let finishOldSave!: () => void;
    native.writeCredential.mockImplementation(async (url, value) => {
      if (value === "stale-refresh")
        await new Promise<void>((resolve) => {
          finishOldSave = resolve;
        });
      native.saved.set(url, value);
    });
    const fetcher = jest.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new URLSearchParams(String(init?.body)).get("grant_type") ===
        "refresh_token"
          ? tokens("stale-access", "stale-refresh")
          : tokens("login-access", "login-refresh")
    );
    const auth = new AndroidManagedRelayAuth(native, fetcher);
    const refreshing = auth.accessToken(endpoint, new AbortController().signal);
    while (!finishOldSave)
      await new Promise((resolve) => setTimeout(resolve, 0));

    const login = auth.login(endpoint);
    while (native.openBrowser.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const state = new URL(native.openBrowser.mock.calls[0][0]).searchParams.get(
      "state"
    )!;
    const callback = auth.acceptCallback(
      `${ANDROID_RELAY_REDIRECT}?code=fresh&state=${state}`
    );
    const loginFinishedBeforeOldSave = await Promise.race([
      login.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10)),
    ]);
    finishOldSave();
    expect(loginFinishedBeforeOldSave).toBe(false);
    expect(await callback).toBe(true);
    await login;
    await refreshing;
    expect(native.saved.get(endpoint)).toBe("login-refresh");
    expect(await auth.accessToken(endpoint, new AbortController().signal)).toBe(
      "login-access"
    );
  });

  it("keeps a rotated credential in RAM with warning when encrypted save fails", async () => {
    const native = bridge();
    native.saved.set(endpoint, "refresh-old");
    native.writeCredential.mockRejectedValueOnce(new Error("disk"));
    const auth = new AndroidManagedRelayAuth(
      native,
      jest.fn(async () => tokens())
    );
    expect(await auth.accessToken(endpoint, new AbortController().signal)).toBe(
      "access-new"
    );
    expect(native.saved.has(endpoint)).toBe(false);
    expect(auth.warning(endpoint)).toMatch(/restart/i);
    expect(await auth.accessToken(endpoint, new AbortController().signal)).toBe(
      "access-new"
    );
  });

  it("reopens with only the renewable credential and gets a fresh access token", async () => {
    const native = bridge();
    native.saved.set(endpoint, "refresh-in-keystore");
    const fetcher = jest.fn(async (_input: RequestInfo | URL) =>
      tokens("new-access", "rotated-refresh")
    );
    const reopened = new AndroidManagedRelayAuth(native, fetcher);
    expect(
      await reopened.accessToken(endpoint, new AbortController().signal)
    ).toBe("new-access");
    expect(native.saved.get(endpoint)).toBe("rotated-refresh");
    expect([...native.saved.values()]).not.toContain("new-access");
  });

  it("expires a pending callback without exchanging or following a different relay", async () => {
    const native = bridge();
    const fetcher = jest.fn(async (_input: RequestInfo | URL) => tokens());
    let now = 100;
    const auth = new AndroidManagedRelayAuth(native, fetcher, () => now);
    const login = auth.login(endpoint);
    while (native.openBrowser.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const state = new URL(native.openBrowser.mock.calls[0][0]).searchParams.get(
      "state"
    )!;
    now += 10 * 60_000;
    expect(
      await auth.acceptCallback(
        `${ANDROID_RELAY_REDIRECT}?code=abc&state=${state}`
      )
    ).toBe(false);
    await expect(login).rejects.toThrow("login_expired");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("cancels pending browser login when its relay is removed", async () => {
    const native = bridge();
    const fetcher = jest.fn(async (_input: RequestInfo | URL) => tokens());
    const auth = new AndroidManagedRelayAuth(native, fetcher);
    const login = auth.login(endpoint);
    while (native.openBrowser.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const state = new URL(native.openBrowser.mock.calls[0][0]).searchParams.get(
      "state"
    )!;
    await auth.erase(endpoint);
    await expect(login).rejects.toThrow("login_cancelled");
    expect(
      await auth.acceptCallback(
        `${ANDROID_RELAY_REDIRECT}?code=abc&state=${state}`
      )
    ).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(native.saved.size).toBe(0);
  });

  it("allows only one browser login preparation at a time", async () => {
    const native = bridge();
    const auth = new AndroidManagedRelayAuth(
      native,
      jest.fn(async (_input: RequestInfo | URL) => tokens())
    );
    const first = auth.login(endpoint);
    await expect(auth.login("https://other.example/v1/relay")).rejects.toThrow(
      "login_already_pending"
    );
    await auth.erase(endpoint);
    await expect(first).rejects.toThrow("login_cancelled");
    expect(native.openBrowser).not.toHaveBeenCalled();
  });

  it("does not persist a late exchange response after removal", async () => {
    const native = bridge();
    let finish!: (response: Response) => void;
    const fetcher = jest.fn(
      (_input: RequestInfo | URL) =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    const auth = new AndroidManagedRelayAuth(native, fetcher);
    const login = auth.login(endpoint);
    while (native.openBrowser.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const state = new URL(native.openBrowser.mock.calls[0][0]).searchParams.get(
      "state"
    )!;
    const callback = auth.acceptCallback(
      `${ANDROID_RELAY_REDIRECT}?code=abc&state=${state}`
    );
    while (fetcher.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const erase = auth.erase(endpoint);
    finish(tokens());
    expect(await callback).toBe(true);
    await erase;
    await expect(login).rejects.toThrow("login_cancelled");
    expect(native.saved.size).toBe(0);
  });
  it("discards a delayed credential refresh from the fenced former runtime", async () => {
    const native = bridge();
    native.saved.set(endpoint, "synthetic-prior-refresh");
    let finish!: (response: Response) => void;
    const fetcher = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        })
    );
    const fence = createIdentityBoundWorkFence();
    const auth = new AndroidManagedRelayAuth(native, fetcher, Date.now, fence);
    const refreshing = auth.accessToken(endpoint, new AbortController().signal);
    while (fetcher.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const held = await fence.acquireFence();
    finish(tokens());
    expect(await refreshing).toBeNull();
    expect(native.writeCredential).not.toHaveBeenCalled();
    await held.release();
    expect(
      await auth.accessToken(endpoint, new AbortController().signal)
    ).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("settles denial through the owning action when the WebView reports an opaque callback path", async () => {
    const native = bridge();
    const fetcher = jest.fn(async (_input: RequestInfo | URL) => tokens());
    const auth = new AndroidManagedRelayAuth(native, fetcher);
    const session = createUiSession();
    const action = session.relayAction("relay", () =>
      performRelayAction(
        "authenticated",
        () => auth.login(endpoint),
        async () => {}
      )
    );
    while (native.openBrowser.mock.calls.length === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    const platformUrl = globalThis.URL;
    const state = new platformUrl(
      native.openBrowser.mock.calls[0][0]
    ).searchParams.get("state")!;
    const callback = `${ANDROID_RELAY_REDIRECT}?error=access_denied&state=${state}`;
    // Controlled platform replay of c813's actual WebView fields for these
    // unchanged URI bytes: host="", pathname="//oauth/callback".
    class RecordedWebViewUrl extends platformUrl {
      get host() {
        return this.protocol === "clipp-relay:" ? "" : super.host;
      }
      get pathname() {
        return this.protocol === "clipp-relay:"
          ? `//${super.host}${super.pathname}`
          : super.pathname;
      }
    }
    globalThis.URL = RecordedWebViewUrl;
    try {
      expect(session.getSnapshot().relayActions.relay.pending).toBe(true);
      expect(await auth.acceptCallback(callback)).toBe(true);
      await action;
      expect(session.getSnapshot().relayActions.relay).toEqual({
        pending: false,
        result: { status: "rejected", error: "authorization_denied" },
      });
      expect(await auth.acceptCallback(callback)).toBe(false);
      expect(fetcher).not.toHaveBeenCalled();
      expect(native.writeCredential).not.toHaveBeenCalled();
    } finally {
      globalThis.URL = platformUrl;
      await auth.erase(endpoint);
      await action;
    }
  });
});
