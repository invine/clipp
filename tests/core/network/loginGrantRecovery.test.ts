import { createHmac } from "node:crypto";
import { deviceRecoveryReply } from "../../fixtures/deviceRecoveryReply";
import {
  executeLoginGrantExchange,
  prepareLoginGrantExchange,
} from "../../../packages/core/network/loginGrantRecovery";
import { RelayAccessError } from "../../../packages/core/network/managedRelayTokens";

const source = { kind: "refresh" as const, refreshToken: "original-refresh" };
let existingGrant: Awaited<ReturnType<typeof prepareLoginGrantExchange>>;
let secret: string;
let publicKey: string;
beforeEach(async () => {
  existingGrant = await prepareLoginGrantExchange(source);
  [secret, publicKey] = existingGrant.recoverySecret.split(".");
});

const renewed = {
  access_token: "new-access",
  refresh_token: "rotated-refresh",
  token_type: "Bearer",
  expires_in: 900,
};

test("a committed refresh can be recovered without resending its predecessor", async () => {
  const post = jest.fn(async (_form: URLSearchParams) => ({
    status: 200,
    body: deviceRecoveryReply(publicKey, existingGrant.exchangeId, renewed),
  }));

  await expect(
    executeLoginGrantExchange("electron", existingGrant, post, "recover")
  ).resolves.toEqual(renewed);

  const proof = createHmac("sha256", Buffer.from(secret, "base64url"))
    .update(`clipp-login-grant-recovery-v2:${existingGrant.exchangeId}`)
    .digest("base64url");
  expect(post).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(post.mock.calls[0][0])).toEqual({
    grant_type: "clipp_recover_login_grant",
    client_id: "electron",
    recovery_exchange_id: existingGrant.exchangeId,
    recovery_proof: proof,
  });
});

test("retries the exact prepared exchange after an authoritative missing result", async () => {
  const post = jest
    .fn(
      async (
        _form: URLSearchParams
      ): Promise<{ status: number; body: unknown }> => ({
        status: 200,
        body: deviceRecoveryReply(publicKey, existingGrant.exchangeId, renewed),
      })
    )
    .mockResolvedValueOnce({
      status: 404,
      body: { error: "exchange_not_found" },
    })
    .mockResolvedValueOnce({
      status: 409,
      body: { error: "recovery_required" },
    });

  await expect(
    executeLoginGrantExchange("electron", existingGrant, post, "recover")
  ).resolves.toEqual(renewed);

  const forms = post.mock.calls.map(([form]) => Object.fromEntries(form));
  expect(forms).toHaveLength(3);
  expect(forms[1]).toEqual({
    client_id: "electron",
    recovery_exchange_id: existingGrant.exchangeId,
    recovery_secret: secret,
    recovery_device_key: publicKey,
    grant_type: "refresh_token",
    refresh_token: "original-refresh",
  });
  expect(forms[0]).toEqual(forms[2]);
});

test.each([404, 429, 503])(
  "keeps the exchange pending after an unrecognized or transient HTTP %i",
  async (status) => {
    const post = jest.fn(async (form: URLSearchParams) => {
      expect(form.has("refresh_token")).toBe(false);
      return { status, body: undefined };
    });

    await expect(
      executeLoginGrantExchange("electron", existingGrant, post, "recover")
    ).rejects.toMatchObject({
      code: "refresh_outcome_pending",
      requiresLogin: false,
    });
    expect(post).toHaveBeenCalledTimes(1);
  }
);

test("reports authoritative refusal without presenting the predecessor", async () => {
  const post = jest.fn(async (form: URLSearchParams) => {
    expect(form.has("refresh_token")).toBe(false);
    return { status: 401, body: { error: "invalid_grant" } };
  });

  await expect(
    executeLoginGrantExchange("electron", existingGrant, post, "recover")
  ).rejects.toMatchObject({
    code: "relay_refused_refresh",
    requiresLogin: true,
  });
  expect(post).toHaveBeenCalledTimes(1);
});

test.each(["offline", "refresh_not_sent", "dns_lookup_failed"] as const)(
  "preserves a proven %s error only before the first submission",
  async (code) => {
    const error = new RelayAccessError(code);
    const post = jest.fn().mockRejectedValue(error);
    await expect(
      executeLoginGrantExchange("android", existingGrant, post, "initial")
    ).rejects.toBe(error);
    await expect(
      executeLoginGrantExchange("extension", existingGrant, post, "recover")
    ).rejects.toMatchObject({ code: "refresh_outcome_pending" });

    post.mockResolvedValueOnce({
      status: 409,
      body: { error: "recovery_required" },
    });
    await expect(
      executeLoginGrantExchange("extension", existingGrant, post, "initial")
    ).rejects.toMatchObject({ code: "refresh_outcome_pending" });
  }
);

test("a different stored device key cannot unwrap a captured response", async () => {
  const otherDevice = await prepareLoginGrantExchange(source);
  const post = jest.fn().mockResolvedValue({
    status: 200,
    body: deviceRecoveryReply(publicKey, existingGrant.exchangeId, renewed),
  });
  await expect(
    executeLoginGrantExchange(
      "electron",
      { ...existingGrant, recoverySecret: otherDevice.recoverySecret },
      post,
      "recover"
    )
  ).rejects.toMatchObject({ code: "refresh_outcome_pending" });
  expect(post).toHaveBeenCalledTimes(1);
});
