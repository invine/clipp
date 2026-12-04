import { deviceRecoveryReply } from "../fixtures/deviceRecoveryReply";
jest.mock(
  "@multiformats/multiaddr",
  () => ({ multiaddr: (value: string) => ({ toString: () => value }) }),
  { virtual: true }
);

import { createExtensionManagedRelayCredentials } from "../../apps/extension/src/managedRelayCredentials";

import {
  createIdentityBoundWorkFence,
  type IdentityBoundWorkFence,
} from "../../packages/core/runtime/identityInitialization";

const endpoint = "https://relay.example/v1/relay";
const extensionId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function harness(
  workFence?: IdentityBoundWorkFence,
  digest?: (bytes: Uint8Array) => Promise<Uint8Array>
) {
  const reportAccess = jest.fn();
  const events: string[] = [];
  const records = new Map<string, unknown>();
  const storage = {
    async restrict() {
      events.push("restrict");
    },
    async read(key: string) {
      events.push("read");
      return records.get(key);
    },
    async write(key: string, value: unknown) {
      events.push("write");
      records.set(key, value);
    },
    async remove(key: string) {
      events.push("remove");
      records.delete(key);
    },
  };
  const identity = {
    extensionId,
    redirectUrl: `https://${extensionId}.chromiumapp.org/clipp-relay`,
    async launch(url: string) {
      const state = new URL(url).searchParams.get("state");
      return `${this.redirectUrl}?code=authorization-code&state=${state}`;
    },
    async open(_url: string) {},
  };
  const fetchToken = jest.fn(async (_url: string, form: URLSearchParams) => {
    events.push(form.get("grant_type")!);
    return {
      access_token: "access-1",
      refresh_token: "refresh-1",
      token_type: "Bearer",
      expires_in: 900,
    };
  });
  const service = createExtensionManagedRelayCredentials({
    storage,
    identity,
    fetchToken,
    registeredExtensionId: extensionId,
    workFence,
    now: () => 1000,
    digest,
    onAccessDiagnostic: reportAccess,
  });
  return {
    service,
    events,
    records,
    identity,
    fetchToken,
    storage,
    reportAccess,
  };
}

it("recovers a committed rotation after the worker restarts without replaying the predecessor", async () => {
  const { identity, storage, records, fetchToken } = harness();
  const launch = jest.spyOn(identity, "launch");
  const key = "managedRelayCredentialV1:" + endpoint;
  records.set(key, { status: "ready", refreshToken: "legacy-predecessor" });
  const token = {
    access_token: "short-successor",
    refresh_token: "renewable-successor",
    token_type: "Bearer",
    expires_in: 900,
  };
  let exchange: string | null = null;
  let deviceKey: string | null = null;
  const requestToken = jest.fn(async (_url: string, form?: URLSearchParams) => {
    if (!form) return { status: 200, body: { login_grant_recovery: 2 } };
    if (form.get("grant_type") === "refresh_token") {
      exchange = form.get("recovery_exchange_id");
      deviceKey = form.get("recovery_device_key");
      expect(exchange).toBeTruthy();
      expect(form.get("refresh_token")).toBe("legacy-predecessor");
      // The service worker crashes after the relay commits the rotation.
      throw new Error("reply_lost");
    }
    expect(form.get("grant_type")).toBe("clipp_recover_login_grant");
    expect(form.get("recovery_exchange_id")).toBe(exchange!);
    expect(form.get("recovery_proof")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(form.has("recovery_secret")).toBe(false);
    expect(form.has("refresh_token")).toBe(false);
    return {
      status: 200,
      body: deviceRecoveryReply(deviceKey, exchange, token),
    };
  });
  const options = {
    identity,
    storage,
    fetchToken,
    requestToken,
    registeredExtensionId: extensionId,
  };
  await expect(
    createExtensionManagedRelayCredentials(options).accessToken(endpoint)
  ).rejects.toMatchObject({ code: "refresh_outcome_pending" });
  const reopened = createExtensionManagedRelayCredentials(options);
  await expect(
    Promise.all([
      reopened.accessToken(endpoint),
      reopened.accessToken(endpoint, { forceRefresh: true }),
    ])
  ).resolves.toEqual(["short-successor", "short-successor"]);
  expect(requestToken).toHaveBeenCalledTimes(3);
  expect(fetchToken).not.toHaveBeenCalled();
  expect(launch).not.toHaveBeenCalled();
  expect(JSON.stringify(records.get(key))).not.toContain("legacy-predecessor");
  expect(JSON.stringify(records.get(key))).not.toContain("short-successor");
});

it("recovers an enrolled browser sign-in after its successor write fails", async () => {
  const { identity, storage, records, fetchToken } = harness();
  const launch = jest.spyOn(identity, "launch");
  const write = storage.write.bind(storage);
  let failSuccessor = true;
  storage.write = async (key, value) => {
    if (failSuccessor && (value as { kind?: string }).kind === "ready") {
      failSuccessor = false;
      throw new Error("local storage unavailable");
    }
    await write(key, value);
  };
  const token = {
    access_token: "enrolled-access",
    refresh_token: "enrolled-renewable",
    token_type: "Bearer",
    expires_in: 900,
  };
  let exchange: string | null = null;
  let deviceKey: string | null = null;
  const requestToken = jest.fn(async (_url: string, form?: URLSearchParams) => {
    if (!form) return { status: 200, body: { login_grant_recovery: 2 } };
    if (form.get("grant_type") === "authorization_code") {
      exchange = form.get("recovery_exchange_id");
      deviceKey = form.get("recovery_device_key");
      expect(exchange).toBeTruthy();
      expect(form.get("code")).toBe("authorization-code");
    } else {
      expect(form.get("grant_type")).toBe("clipp_recover_login_grant");
      expect(form.get("recovery_exchange_id")).toBe(exchange!);
      return {
        status: 200,
        body: deviceRecoveryReply(deviceKey, exchange, token),
      };
    }
    return { status: 200, body: token };
  });
  const options = {
    identity,
    storage,
    fetchToken,
    requestToken,
    registeredExtensionId: extensionId,
  };
  await expect(
    createExtensionManagedRelayCredentials(options).interactiveLogin(endpoint)
  ).rejects.toMatchObject({ code: "refresh_outcome_pending" });
  expect(JSON.stringify([...records.values()])).not.toContain(
    "enrolled-access"
  );
  await expect(
    createExtensionManagedRelayCredentials(options).accessToken(endpoint)
  ).resolves.toBe("enrolled-access");
  expect(launch).toHaveBeenCalledTimes(1);
  expect(requestToken).toHaveBeenCalledTimes(3);
  expect(fetchToken).not.toHaveBeenCalled();
  expect(JSON.stringify([...records.values()])).not.toContain(
    "authorization-code"
  );
});

it("keeps the usable successor private when a prepared write fails locally", async () => {
  const { identity, storage, records, fetchToken } = harness();
  const key = "managedRelayCredentialV1:" + endpoint;
  records.set(key, { status: "ready", refreshToken: "legacy-carried" });
  const write = storage.write.bind(storage);
  const failWrite = jest
    .fn(write)
    .mockRejectedValueOnce(new Error("temporary storage failure"));
  storage.write = failWrite;
  const requestToken = jest.fn(async (_url: string, form?: URLSearchParams) =>
    form
      ? {
          status: 200,
          body: {
            access_token: "short",
            refresh_token: "successor",
            token_type: "Bearer",
            expires_in: 900,
          },
        }
      : { status: 200, body: { login_grant_recovery: 2 } }
  );
  const service = createExtensionManagedRelayCredentials({
    identity,
    storage,
    fetchToken,
    requestToken,
    registeredExtensionId: extensionId,
  });
  await expect(service.accessToken(endpoint)).rejects.toMatchObject({
    code: "credential_storage_unavailable",
  });
  expect(requestToken.mock.calls.every(([, form]) => form === undefined)).toBe(
    true
  );
  expect(records.get(key)).toEqual({
    status: "ready",
    refreshToken: "legacy-carried",
  });
  await expect(service.accessToken(endpoint)).resolves.toBe("short");
});

it("keeps legacy exchanges on relays that do not advertise recovery", async () => {
  const { identity, storage, records, fetchToken } = harness();
  records.set("managedRelayCredentialV1:" + endpoint, {
    status: "ready",
    refreshToken: "old",
  });
  const requestToken = jest.fn(async () => ({ status: 405, body: undefined }));
  await expect(
    createExtensionManagedRelayCredentials({
      identity,
      storage,
      fetchToken,
      requestToken,
      registeredExtensionId: extensionId,
    }).accessToken(endpoint)
  ).resolves.toBe("access-1");
  expect(requestToken).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(fetchToken.mock.calls[0][1])).toEqual({
    grant_type: "refresh_token",
    client_id: "extension",
    refresh_token: "old",
  });
});

it.each(["remove", "refuse"])(
  "does not publish a pending token after %s",
  async (action) => {
    const { identity, storage, records, fetchToken } = harness();
    const key = "managedRelayCredentialV1:" + endpoint;
    records.set(key, { status: "ready", refreshToken: "previous" });
    let started!: () => void;
    let reply!: (value: { status: number; body?: unknown }) => void;
    const startedRecovery = new Promise<void>((resolve) => {
      started = resolve;
    });
    const response = new Promise<{ status: number; body?: unknown }>(
      (resolve) => {
        reply = resolve;
      }
    );
    let deviceKey: string | null = null;
    let exchange: string | null = null;
    const requestToken = jest.fn(
      async (_url: string, form?: URLSearchParams) => {
        if (!form) return { status: 200, body: { login_grant_recovery: 2 } };
        if (form.get("grant_type") === "refresh_token") {
          deviceKey = form.get("recovery_device_key");
          exchange = form.get("recovery_exchange_id");
          throw new Error("ambiguous");
        }
        started();
        const result = await response;
        return {
          status: result.status,
          body:
            result.status === 200
              ? deviceRecoveryReply(deviceKey, exchange, result.body)
              : result.body,
        };
      }
    );
    const options = {
      identity,
      storage,
      fetchToken,
      requestToken,
      registeredExtensionId: extensionId,
    };
    await expect(
      createExtensionManagedRelayCredentials(options).accessToken(endpoint)
    ).rejects.toMatchObject({ code: "refresh_outcome_pending" });
    const reopened = createExtensionManagedRelayCredentials(options);
    const access = reopened.accessToken(endpoint);
    await startedRecovery;
    if (action === "remove") {
      const remove = reopened.eraseCredentials(endpoint);
      reply({
        status: 200,
        body: {
          access_token: "short",
          refresh_token: "new",
          token_type: "Bearer",
          expires_in: 900,
        },
      });
      await expect(access).resolves.toBeNull();
      await remove;
    } else {
      reply({ status: 401 });
      await expect(access).rejects.toMatchObject({
        code: "relay_refused_refresh",
      });
    }
    expect(records.has(key)).toBe(false);
    await expect(
      createExtensionManagedRelayCredentials(options).accessToken(endpoint)
    ).resolves.toBeNull();
    expect(requestToken).toHaveBeenCalledTimes(3);
    expect(fetchToken).not.toHaveBeenCalled();
  }
);

describe("Chrome managed relay credentials", () => {
  it("reports cache reuse and refresh failure without logging token material", async () => {
    const { service, fetchToken, reportAccess } = harness();
    await service.interactiveLogin(endpoint);
    expect(await service.accessToken(endpoint)).toBe("access-1");
    fetchToken.mockRejectedValueOnce(
      new Error("private response with token canary")
    );
    await expect(
      service.accessToken(endpoint, { forceRefresh: true })
    ).rejects.toMatchObject({
      code: "refresh_outcome_unknown",
    });
    expect(reportAccess.mock.calls.map(([event]) => event)).toEqual([
      { phase: "enrollment_started" },
      { phase: "exchange_succeeded" },
      { phase: "credential_write", state: "ready", outcome: "saved" },
      { phase: "cached", expiresAt: 901_000 },
      { phase: "credential_read", state: "ready" },
      { phase: "refresh_started" },
      { phase: "refresh_failed", reason: "unexpected_failure" },
    ]);
  });

  it("retries a temporary local storage read error without losing the existing credential", async () => {
    const { service, fetchToken, records, identity, storage } = harness();
    await service.interactiveLogin(endpoint);
    const read = storage.read.bind(storage);
    storage.read = jest
      .fn(read)
      .mockRejectedValueOnce(new Error("storage temporarily unavailable"));
    const reopened = createExtensionManagedRelayCredentials({
      storage,
      identity,
      fetchToken,
      registeredExtensionId: extensionId,
    });
    await expect(reopened.accessToken(endpoint)).rejects.toMatchObject({
      code: "credential_storage_unavailable",
    });
    expect(JSON.stringify([...records.values()])).toContain("refresh-1");
    expect(fetchToken).toHaveBeenCalledTimes(1);
    await expect(reopened.accessToken(endpoint)).resolves.toBe("access-1");
  });

  it("restricts local storage before credential reads and keeps first adoption empty", async () => {
    const { service, events } = harness();
    expect(await service.accessToken(endpoint)).toBeNull();
    expect(events).toEqual(["restrict", "read"]);
  });

  it("uses exact Chrome callback and fresh PKCE on explicit login", async () => {
    const { service, records, fetchToken } = harness();
    await service.interactiveLogin(endpoint);
    expect(fetchToken).toHaveBeenCalledTimes(1);
    const [url, form] = fetchToken.mock.calls[0];
    expect(url).toBe("https://relay.example/oauth/token");
    expect(form.get("redirect_uri")).toBe(
      `https://${extensionId}.chromiumapp.org/clipp-relay`
    );
    expect(form.get("client_id")).toBe("extension");
    expect(form.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify([...records.values()])).toContain("refresh-1");
    expect(JSON.stringify([...records.values()])).not.toContain("access-1");
  });

  it("rejects callback state mismatch and unregistered IDs before token exchange", async () => {
    const { service, identity, fetchToken } = harness();
    identity.launch = async () => `${identity.redirectUrl}?code=x&state=wrong`;
    await expect(service.interactiveLogin(endpoint)).rejects.toThrow(/state/);
    expect(fetchToken).not.toHaveBeenCalled();
    const bad = createExtensionManagedRelayCredentials({
      storage: {
        restrict: async () => {},
        read: async () => undefined,
        write: async () => {},
        remove: async () => {},
      },
      identity,
      fetchToken,
      registeredExtensionId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    await expect(bad.interactiveLogin(endpoint)).rejects.toThrow(/registered/);
  });

  it("rejects a callback delivered to a different extension origin", async () => {
    const { service, identity, fetchToken } = harness();
    identity.launch = async (url) =>
      `https://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.chromiumapp.org/clipp-relay?code=x&state=${new URL(url).searchParams.get("state")}`;
    await expect(service.interactiveLogin(endpoint)).rejects.toThrow(
      /callback/
    );
    expect(fetchToken).not.toHaveBeenCalled();
  });

  it("gives pending-account guidance only for access_denied", async () => {
    const { service, identity, fetchToken } = harness();
    identity.launch = async (url) =>
      `${identity.redirectUrl}?error=access_denied&state=${new URL(url).searchParams.get("state")}`;
    await expect(service.interactiveLogin(endpoint)).rejects.toThrow(
      /pending.*approval/i
    );
    identity.launch = async (url) =>
      `${identity.redirectUrl}?error=server_error&state=${new URL(url).searchParams.get("state")}`;
    await expect(service.interactiveLogin(endpoint)).rejects.toThrow(
      /authorization failed/i
    );
    expect(fetchToken).not.toHaveBeenCalled();
  });

  it("single-flights refresh and marks the old credential unusable before the request", async () => {
    const { service, records, events, fetchToken } = harness();
    await service.interactiveLogin(endpoint);
    let release!: () => void;
    fetchToken.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        access_token: "access-2",
        refresh_token: "refresh-2",
        token_type: "Bearer",
        expires_in: 900,
      };
    });
    const first = service.accessToken(endpoint, { forceRefresh: true });
    const second = service.accessToken(endpoint, { forceRefresh: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(JSON.stringify([...records.values()])).toContain("refreshing");
    release();
    expect(await Promise.all([first, second])).toEqual([
      "access-2",
      "access-2",
    ]);
    expect(fetchToken).toHaveBeenCalledTimes(2);
    expect(fetchToken.mock.calls[1][1].get("grant_type")).toBe("refresh_token");
    expect(JSON.stringify([...records.values()])).not.toContain("refresh-1");
  });

  it("does not replay a consumed refresh credential after worker restart", async () => {
    const { service, records, identity, storage, fetchToken } = harness();
    await service.interactiveLogin(endpoint);
    fetchToken.mockImplementationOnce(async () => {
      throw new Error("response_lost");
    });
    await expect(
      service.accessToken(endpoint, { forceRefresh: true })
    ).rejects.toMatchObject({
      code: "refresh_outcome_unknown",
    });
    expect(JSON.stringify([...records.values()])).toContain("refreshing");
    const restarted = createExtensionManagedRelayCredentials({
      storage,
      identity,
      fetchToken,
      registeredExtensionId: extensionId,
    });
    await expect(restarted.accessToken(endpoint)).rejects.toMatchObject({
      code: "refresh_outcome_unknown",
    });
    expect(fetchToken).toHaveBeenCalledTimes(2);
  });

  it("keeps a rotated credential only in RAM and warns when persistence fails", async () => {
    const { service, storage, records, fetchToken } = harness();
    await service.interactiveLogin(endpoint);
    storage.write = async (_key, value) => {
      if ((value as { status: string }).status === "ready")
        throw new Error("disk_full");
      records.set(_key, value);
    };
    fetchToken.mockImplementationOnce(async () => ({
      access_token: "access-2",
      refresh_token: "refresh-2",
      token_type: "Bearer",
      expires_in: 900,
    }));
    expect(await service.accessToken(endpoint, { forceRefresh: true })).toBe(
      "access-2"
    );
    expect(service.warning(endpoint)).toMatch(/restart/);
    expect(JSON.stringify([...records.values()])).toContain("refreshing");
    expect(JSON.stringify([...records.values()])).not.toContain("refresh-1");
  });

  it("serializes refresh, replacement login and removal for one endpoint", async () => {
    const { service, fetchToken, records } = harness();
    await service.interactiveLogin(endpoint);
    let release!: () => void;
    fetchToken.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        access_token: "old-access",
        refresh_token: "old-rotation",
        token_type: "Bearer",
        expires_in: 900,
      };
    });
    fetchToken.mockImplementationOnce(async () => ({
      access_token: "new-access",
      refresh_token: "new-refresh",
      token_type: "Bearer",
      expires_in: 900,
    }));
    const refresh = service.accessToken(endpoint, { forceRefresh: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const login = service.interactiveLogin(endpoint);
    release();
    await refresh;
    await login;
    expect(await service.accessToken(endpoint)).toBe("new-access");
    expect(JSON.stringify([...records.values()])).toContain("new-refresh");
    await service.eraseCredentials(endpoint);
    expect(await service.accessToken(endpoint)).toBeNull();
    expect(records.size).toBe(0);
  });

  it("does not save a login that completes after its configuration was removed", async () => {
    const { service, identity, records, fetchToken } = harness();
    let complete!: (callback: string) => void;
    let browserStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      browserStarted = resolve;
    });
    identity.launch = (url) =>
      new Promise<string>((resolve) => {
        complete = (callback) =>
          resolve(
            `${callback}?code=x&state=${new URL(url).searchParams.get("state")}`
          );
        browserStarted();
      });
    const login = service.interactiveLogin(endpoint);
    await started;
    await service.eraseCredentials(endpoint);
    complete(identity.redirectUrl);
    await expect(login).rejects.toThrow(/superseded/);
    expect(records.size).toBe(0);
    expect(fetchToken).not.toHaveBeenCalled();
  });

  it("withholds an in-flight refresh response once credential cleanup begins", async () => {
    const { service, fetchToken, records } = harness();
    await service.interactiveLogin(endpoint);
    let release!: () => void;
    fetchToken.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        access_token: "stale-access",
        refresh_token: "stale-refresh",
        token_type: "Bearer",
        expires_in: 900,
      };
    });
    const refresh = service.accessToken(endpoint, { forceRefresh: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const removal = service.eraseCredentials(endpoint);
    release();
    await expect(refresh).resolves.toBeNull();
    await removal;
    expect(records.size).toBe(0);
  });

  it("opens one browser flow for concurrent explicit login requests after verifier hashing", async () => {
    let releaseDigest!: (bytes: Uint8Array) => void;
    const pendingDigest = new Promise<Uint8Array>((resolve) => {
      releaseDigest = resolve;
    });
    let markHashingStarted!: () => void;
    const hashingStarted = new Promise<void>((resolve) => {
      markHashingStarted = resolve;
    });
    const { service, identity, fetchToken } = harness(undefined, () => {
      markHashingStarted();
      return pendingDigest;
    });
    let markBrowserLaunched!: () => void;
    const browserLaunched = new Promise<void>((resolve) => {
      markBrowserLaunched = resolve;
    });
    let complete!: () => void;
    const launch = jest.fn(
      (url: string) =>
        new Promise<string>((resolve) => {
          complete = () =>
            resolve(
              `${identity.redirectUrl}?code=x&state=${new URL(url).searchParams.get("state")}`
            );
          markBrowserLaunched();
        })
    );
    identity.launch = launch;
    const first = service.interactiveLogin(endpoint);
    const second = service.interactiveLogin(endpoint);
    await hashingStarted;
    expect(launch).not.toHaveBeenCalled();
    releaseDigest(new Uint8Array(32));
    await browserLaunched;
    expect(launch).toHaveBeenCalledTimes(1);
    complete();
    await Promise.all([first, second]);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(fetchToken).toHaveBeenCalledTimes(1);
  });
});

it("a delayed Chrome login callback cannot persist or adopt credentials after reset admission closes", async () => {
  const work = createIdentityBoundWorkFence();
  const { service, identity, records, fetchToken } = harness(work);
  await service.interactiveLogin(endpoint);
  const saved = [...records.entries()];
  let reply!: () => void;
  let entered!: () => void;
  const launching = new Promise<void>((resolve) => {
    entered = resolve;
  });
  identity.launch = async (url) => {
    entered();
    await new Promise<void>((resolve) => {
      reply = resolve;
    });
    return `${identity.redirectUrl}?code=retired-code&state=${new URL(url).searchParams.get("state")}`;
  };
  const login = service.interactiveLogin(endpoint);
  await launching;
  const fence = await work.acquireFence();
  reply();
  await expect(login).rejects.toThrow("identity_runtime_suspended");
  expect([...records.entries()]).toEqual(saved);
  expect(fetchToken).toHaveBeenCalledTimes(1);
  await fence.release();
  expect(await service.accessToken(endpoint)).toBe("access-1");
});

it("a token exchange that finishes after reset fencing cannot replace its last durable credential state", async () => {
  const work = createIdentityBoundWorkFence();
  const { service, records, fetchToken } = harness(work);
  await service.interactiveLogin(endpoint);
  let finish!: () => void;
  let entered!: () => void;
  const exchanging = new Promise<void>((resolve) => {
    entered = resolve;
  });
  fetchToken.mockImplementationOnce(async () => {
    entered();
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return {
      access_token: "retired-access",
      refresh_token: "retired-refresh",
      token_type: "Bearer",
      expires_in: 900,
    };
  });
  const login = service.interactiveLogin(endpoint);
  await exchanging;
  const saved = [...records.entries()];
  const fence = await work.acquireFence();
  finish();
  await expect(login).rejects.toThrow("identity_runtime_suspended");
  expect([...records.entries()]).toEqual(saved);
  await fence.release();
  expect(await service.accessToken(endpoint)).toBe("access-1");
});

it("a refresh reply from before a rejected reset stays retired after provisional admission reopens", async () => {
  const work = createIdentityBoundWorkFence();
  const { service, records, fetchToken } = harness(work);
  await service.interactiveLogin(endpoint);
  let finish!: () => void;
  let entered!: () => void;
  const exchanging = new Promise<void>((resolve) => {
    entered = resolve;
  });
  fetchToken.mockImplementationOnce(async () => {
    entered();
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return {
      access_token: "retired-access",
      refresh_token: "retired-refresh",
      token_type: "Bearer",
      expires_in: 900,
    };
  });
  const refresh = service.accessToken(endpoint, { forceRefresh: true });
  await exchanging;
  const saved = [...records.entries()];
  const fence = await work.acquireFence();
  await fence.release();
  finish();
  await expect(refresh).rejects.toThrow("identity_runtime_retired");
  expect([...records.entries()]).toEqual(saved);
  expect(await service.accessToken(endpoint)).toBe("access-1");
});
