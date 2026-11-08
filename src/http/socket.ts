export type SocketOptions = {
  /** Each text message of the server. A binary message is left out. */
  readonly onMessage: (text: string) => void;
  /** The socket opens: at the first connection, and at each one after. A socket of a context starts with its state again. */
  readonly onOpen?: () => void;
  /** The socket closed, with its code and its reason, which the client did not ask: it connects again. */
  readonly onClose?: (code: number, reason: string) => void;
  /** How long it waits before it connects again, in milliseconds: 1 s by default. */
  readonly retryMs?: number;
  /** A connection that fails before it opens waits twice as long as the one before, up to this, in milliseconds: 30 s by default. */
  readonly maxRetryMs?: number;
};

/** A WebSocket that an adapter holds, until it closes it. */
export type ClientSocket = {
  /** Sends a text message: false when the socket is not open, and the message goes nowhere. */
  send(text: string): boolean;
  close(): void;
};

/** The address of a WebSocket: one of the page, as `/hub/socket`, on the host of the page, in ws: or wss: as the page is http: or https:. */
function addressOf(url: string): string {
  const address = new URL(url, globalThis.location?.href);
  address.protocol = address.protocol.replace("http", "ws");
  return address.href;
}

/**
 * Opens a WebSocket, and opens it again each time it closes without the client asking, as when the backend stops: after `retryMs`; after
 * a connection that fails before it opens, twice as long each time, up to `maxRetryMs`. The address may be one of the page. `close`
 * closes it for good (1000).
 */
export function openSocket(url: string, { onMessage, onOpen, onClose, retryMs = 1000, maxRetryMs = 30_000 }: SocketOptions): ClientSocket {
  const address = addressOf(url);
  let socket: WebSocket;
  let closed = false;
  let failures = 0;
  let next: ReturnType<typeof setTimeout> | undefined;
  const connect = () => {
    const current = new WebSocket(address);
    socket = current;
    let opened = false;
    current.addEventListener("open", () => {
      opened = true;
      failures = 0;
      onOpen?.();
    });
    current.addEventListener("message", ({ data }: MessageEvent<unknown>) => { if (typeof data === "string") onMessage(data); });
    current.addEventListener("close", ({ code, reason }) => {
      if (closed) return;
      if (!opened) failures++;
      onClose?.(code, reason);
      next = setTimeout(connect, Math.min(retryMs * 2 ** Math.max(failures - 1, 0), maxRetryMs));
    });
  };
  connect();
  return {
    send: text => {
      if (socket.readyState !== WebSocket.OPEN) return false;
      socket.send(text);
      return true;
    },
    close: () => {
      closed = true;
      clearTimeout(next);
      socket.close(1000, "The client leaves");
    }
  };
}
