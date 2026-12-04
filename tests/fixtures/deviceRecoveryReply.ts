import { createCipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";

/** Builds a relay response using only the device public key from the form. */
export function deviceRecoveryReply(
  publicKey: string | null,
  exchangeId: string | null,
  body: unknown
) {
  if (!publicKey || !exchangeId) throw new Error("missing recovery binding");
  const ephemeral = createECDH("prime256v1");
  ephemeral.generateKeys();
  const shared = ephemeral.computeSecret(Buffer.from(publicKey, "base64url"));
  const exchange = Buffer.from(exchangeId, "base64url");
  const key = Buffer.from(
    hkdfSync(
      "sha256",
      shared,
      exchange,
      "clipp-login-grant-device-response-v2",
      32
    )
  );
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(exchange);
  const encrypted = Buffer.concat([
    nonce,
    cipher.update(JSON.stringify(body), "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return {
    recovery_public_key: ephemeral.getPublicKey().toString("base64url"),
    recovery_sealed_response: encrypted.toString("base64url"),
  };
}
