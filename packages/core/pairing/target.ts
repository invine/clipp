import type { MessagingTransport } from "../messaging/transport";
import { decodePairingTarget, type PairingTarget } from "./v2";

type PairingTargetPreflight =
  | { ok: true; target: PairingTarget }
  | {
      ok: false;
      error: "invalid_pairing_target" | "identity_unavailable" | "self_target";
    };

/** Check the destination before dialing or starting a host transport. */
export async function preflightPairingTarget(
  text: string,
  localPeer: string | (() => string | null | Promise<string | null>)
): Promise<PairingTargetPreflight> {
  const target = decodePairingTarget(text);
  if (!target) return { ok: false, error: "invalid_pairing_target" };
  const localPeerId =
    typeof localPeer === "string" ? localPeer : await localPeer();
  if (!localPeerId) return { ok: false, error: "identity_unavailable" };
  if (target.targetPeerId === localPeerId)
    return { ok: false, error: "self_target" };
  return { ok: true, target };
}

export async function importPairingTargetAndRequest(
  options: ({ text: string } | { target: PairingTarget }) & {
    network: MessagingTransport;
    request(targetPeerId: string): Promise<Uint8Array>;
  }
): Promise<PairingTarget> {
  const target =
    "target" in options ? options.target : decodePairingTarget(options.text);
  if (!target) throw new Error("invalid_pairing_target");
  if (!options.network.importSignedPeerRecord)
    throw new Error("signed_peer_record_unavailable");
  await options.network.importSignedPeerRecord(
    target.targetPeerId,
    target.signedPeerRecord
  );
  // The payload record is preferred, but a stale target may be refreshed only
  // through this exact Peer ID lookup.  It never enumerates other devices.
  // The embedded record has already passed signature and subject verification.
  // An unavailable lookup or older relay registration must not prevent dialing
  // with the verified reachability retained by the peer store.
  await options.network
    .refreshPeerRecord?.(target.targetPeerId)
    .catch((error) => {
      if (error instanceof Error && error.message === "revoked_peer")
        throw error;
    });
  await options.network.connect(target.targetPeerId);
  await options.request(target.targetPeerId);
  return target;
}
