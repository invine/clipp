import { isRelayIncidentReference } from "../../../packages/core/network/relaySignInIncidents";
import {
  isRelayAccessFailureCode,
  type RelayAccessFailureCode,
} from "../../../packages/core/network/managedRelayTokens";
import { canonicalDiscoveryUrl } from "../../../packages/core/network/managedRelays";

export const MANAGED_RELAY_PORT = "managed-relay-access-v1";

export type AccessRequest = {
  action: "accessToken";
  discoveryUrl: string;
  runtimeGeneration?: string;
  incident?: { attempt: string; configurationKey: string };
};
export type AccessReply =
  | { accessToken: string | null; warning?: string }
  | { failure: RelayAccessFailureCode }
  | { error: string };

export function parseAccessRequest(value: unknown): AccessRequest | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const request = value as Record<string, unknown>;
  if (
    Object.keys(request).some(
      (key) =>
        !["action", "discoveryUrl", "runtimeGeneration", "incident"].includes(
          key
        )
    ) ||
    request.action !== "accessToken" ||
    (request.runtimeGeneration !== undefined &&
      typeof request.runtimeGeneration !== "string")
  )
    return null;
  const incident = request.incident as Record<string, unknown> | undefined;
  if (
    request.incident !== undefined &&
    (!incident ||
      typeof incident !== "object" ||
      !isRelayIncidentReference(incident.attempt) ||
      typeof incident.configurationKey !== "string")
  )
    return null;
  try {
    return {
      action: "accessToken",
      ...(incident
        ? {
            incident: {
              attempt: incident.attempt as string,
              configurationKey: incident.configurationKey as string,
            },
          }
        : {}),
      discoveryUrl: canonicalDiscoveryUrl(request.discoveryUrl as string),
      ...(typeof request.runtimeGeneration === "string"
        ? { runtimeGeneration: request.runtimeGeneration }
        : {}),
    };
  } catch {
    return null;
  }
}

export function authorizedManagedRelayPort(
  sender: { id?: string; url?: string } | undefined,
  extensionId: string,
  offscreenUrl: string,
  portName: string
): boolean {
  return (
    sender?.id === extensionId &&
    sender.url === offscreenUrl &&
    portName === MANAGED_RELAY_PORT
  );
}

export function parseAccessReply(value: unknown): AccessReply | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const reply = value as Record<string, unknown>;
  if (
    Object.keys(reply).some(
      (key) => !["accessToken", "warning", "failure", "error"].includes(key)
    )
  )
    return null;
  if (Object.keys(reply).length === 1) {
    if (typeof reply.error === "string") return { error: reply.error };
    if (isRelayAccessFailureCode(reply.failure))
      return { failure: reply.failure };
  }
  if (
    (typeof reply.accessToken === "string" || reply.accessToken === null) &&
    (reply.warning === undefined || typeof reply.warning === "string") &&
    !Object.prototype.hasOwnProperty.call(reply, "error") &&
    !Object.prototype.hasOwnProperty.call(reply, "failure")
  ) {
    return {
      accessToken: reply.accessToken as string | null,
      warning: reply.warning as string | undefined,
    };
  }
  return null;
}
