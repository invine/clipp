import type { Duplex } from "node:stream";

type Handler = (method: string, params: unknown) => Promise<unknown>;
type Pending = {
  resolve(value: unknown): void;
  reject(error: Error): void;
};
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

function safeError(error: unknown): string {
  return error instanceof Error && /^[a-z0-9_-]{1,80}$/.test(error.message)
    ? error.message
    : "service_peer_operation_failed";
}

/** Releases pending work if either process closes the private ownership socket. */
export function createServicePeerRpc(socket: Duplex, handle: Handler) {
  let sequence = 0;
  let buffered = "";
  let closed = false;
  const pending = new Map<number, Pending>();

  function close() {
    if (closed) return;
    closed = true;
    for (const request of pending.values())
      request.reject(new Error("service_peer_owner_disconnected"));
    pending.clear();
    socket.destroy();
  }

  function send(message: object) {
    if (closed) throw new Error("service_peer_owner_disconnected");
    const json = JSON.stringify(message);
    if (Buffer.byteLength(json) + 1 > MAX_FRAME_BYTES)
      throw new Error("service_peer_frame_too_large");
    socket.write(json + "\n");
  }

  async function receive(line: string) {
    if (Buffer.byteLength(line) > MAX_FRAME_BYTES)
      throw new Error("service_peer_frame_too_large");
    const message: unknown = JSON.parse(line);
    if (!message || typeof message !== "object" || !("id" in message))
      throw new Error("invalid_service_peer_message");

    if ("method" in message) {
      if (typeof message.method !== "string")
        throw new Error("invalid_service_peer_message");
      const { id, method } = message;
      try {
        const result = await handle(
          method,
          "params" in message ? message.params : undefined
        );
        send({ id, result: result ?? null });
      } catch (error) {
        send({ id, error: safeError(error) });
      }
      return;
    }
    if (typeof message.id !== "number")
      throw new Error("invalid_service_peer_message");
    const waiting = pending.get(message.id);
    if (!waiting) return;
    pending.delete(message.id);
    if ("error" in message) {
      const reason = message.error;
      waiting.reject(
        new Error(
          typeof reason === "string" && /^[a-z0-9_-]{1,80}$/.test(reason)
            ? reason
            : "service_peer_operation_failed"
        )
      );
    } else if ("result" in message) waiting.resolve(message.result);
    else waiting.reject(new Error("invalid_service_peer_response"));
  }

  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffered += chunk;
    let end: number;
    while ((end = buffered.indexOf("\n")) !== -1 && !closed) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      void receive(line).catch(close);
    }
    if (Buffer.byteLength(buffered) > MAX_FRAME_BYTES) close();
  });
  socket.on("error", close);
  socket.on("close", close);
  socket.on("end", close);

  return {
    request<T>(method: string, params: object = {}): Promise<T> {
      return new Promise<unknown>((resolve, reject) => {
        const id = ++sequence;
        pending.set(id, { resolve, reject });
        try {
          send({ id, method, params });
        } catch (error) {
          pending.delete(id);
          reject(error);
        }
      }) as Promise<T>;
    },
    close,
  };
}
