import {
  RelayAccessError,
  relayNetworkOffline,
  relayRefreshWasRefused,
  type ManagedRelayTokenResponse,
} from "../../../packages/core/network/managedRelayTokens";
import type { LoginGrantTokenReply } from "../../../packages/core/network/loginGrantRecovery";

type RequestOptions = { fetch?: typeof fetch; timeoutMs?: number };

const MAX_TOKEN_RESPONSE_BYTES = 16_384;

export async function postManagedRelayToken(
  url: string,
  form: URLSearchParams,
  options: RequestOptions = {}
): Promise<ManagedRelayTokenResponse> {
  const result = await tokenReply(url, form, options, (response) => {
    if (
      form.get("grant_type") === "refresh_token" &&
      relayRefreshWasRefused(response.status)
    )
      throw new RelayAccessError("relay_refused_refresh");
    if (!response.ok)
      throw new Error(
        response.status === 400 || response.status === 401
          ? "relay_login_needed"
          : "relay_token_unavailable"
      );
    return true;
  });
  return result.body as ManagedRelayTokenResponse;
}

export function requestManagedRelayToken(
  url: string,
  form?: URLSearchParams,
  options: RequestOptions = {}
): Promise<LoginGrantTokenReply> {
  return tokenReply(
    url,
    form,
    options,
    (response) =>
      response.status === 200 ||
      (form !== undefined &&
        (response.status === 404 || response.status === 409))
  );
}

async function tokenReply(
  url: string,
  form: URLSearchParams | undefined,
  options: RequestOptions,
  readBody: (response: Response) => boolean
): Promise<LoginGrantTokenReply> {
  if (relayNetworkOffline()) throw new RelayAccessError("offline");
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 10_000;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(new Error("relay_token_timeout"));
    }, timeoutMs);
  });
  const request = (async () => {
    const response = await (options.fetch ?? fetch)(url, {
      ...(form
        ? {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: form.toString(),
          }
        : { method: "GET" }),
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: controller.signal,
    });
    if (!readBody(response))
      return { status: response.status, body: undefined };
    const contentLength = Number(response.headers.get("Content-Length"));
    if (contentLength > MAX_TOKEN_RESPONSE_BYTES)
      throw new Error("relay_token_response_too_large");
    if (!response.body) throw new Error("relay_token_response_missing_body");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      let reading = true;
      while (reading) {
        const part = await reader.read();
        if (part.done) {
          reading = false;
          continue;
        }
        length += part.value.byteLength;
        if (length > MAX_TOKEN_RESPONSE_BYTES)
          throw new Error("relay_token_response_too_large");
        chunks.push(part.value);
      }
    } finally {
      if (length > MAX_TOKEN_RESPONSE_BYTES)
        await reader.cancel().catch(() => undefined);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      return {
        status: response.status,
        body: JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes)
        ),
      };
    } catch (error) {
      // An older endpoint can respond to the capability probe with an unrelated page.
      // Only a parsed positive capability selects the recovery protocol.
      if (!form) return { status: response.status, body: undefined };
      throw error;
    }
  })();
  try {
    return await Promise.race([request, deadline]);
  } finally {
    if (timeout) clearTimeout(timeout);
    controller.abort();
  }
}
