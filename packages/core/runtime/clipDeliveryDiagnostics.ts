import { v4 as randomReference } from "uuid";

// Association is process-local and bounded. Only the unrelated random
// references leave this map, including when a Clip came from another device.
const references = new Map<string, string>();
const MAX_REFERENCES = 512;

export function clipDeliveryDetails(clipId: string) {
  const existing = references.get(clipId);
  if (existing) return { clipReference: existing };
  try {
    const clipReference = `clip-${randomReference()}`;
    references.set(clipId, clipReference);
    if (references.size > MAX_REFERENCES)
      references.delete(references.keys().next().value!);
    return { clipReference };
  } catch {
    // A missing diagnostic reference cannot interfere with Clip exchange.
    return {};
  }
}

export function clipDeliveryElapsed(started: number) {
  return Math.max(0, Math.round(performance.now() - started));
}
