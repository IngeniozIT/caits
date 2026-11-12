import { systemScheduler, type Scheduler } from "../time/Scheduler.js";

export type SocketOptions = {
  /** Each text message of the server. A binary message is left out. */
  readonly onMessage: (text: string) => void;
  /** The socket opens: at the first connection, and at each one after. A socket of a context starts with its state again. */
  readonly onOpen?: () => void;
  /**
   * The socket closed, with its code and its reason, which the client did not ask: it connects again, unless onClose calls `close`. A
   * browser sees a refused upgrade, as the problem of a client that may not open the socket, as a close with 1006 before it opens.
   */
  readonly onClose?: (code: number, reason: string) => void;
  /** How long it waits before it connects again, in milliseconds: 1 s by default. */
  readonly retryMs?: number;
  /**
   * A connection that fails waits twice as long as the one before, up to this, in milliseconds: 30 s by default. It caps only the waits
   * that grow: a wait never gets shorter than `retryMs`.
   */
  readonly maxRetryMs?: number;
  /** The time of the waits between two connections: that of the computer by default; a test gives a FakeScheduler. */
  readonly scheduler?: Scheduler;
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

/** The code of a socket that the server closes because it failed: the client waits longer each time, as for a refusal. */
const INTERNAL_ERROR = 1011;

/**
 * Opens a WebSocket, and opens it again each time it closes without the client asking, as when the backend stops: after `retryMs`; after
 * a connection that fails, twice as long each time, up to `maxRetryMs`. A connection fails when the server refuses it (a close with 1006
 * before it opens, in a browser), when it closes before its first message, as a server that fails at once, or with 1011, the internal
 * error of the server. One that got a message, and closes otherwise, starts the waits again from the first one. The address may be one
 * of the page. `close` closes it for good (1000), also in onClose.
 */
export function openSocket(url: string, { onMessage, onOpen, onClose, retryMs = 1000, maxRetryMs = 30_000, scheduler = systemScheduler }: SocketOptions): ClientSocket {
  const address = addressOf(url);
  let socket: WebSocket;
  let closed = false;
  let failures = 0;
  const leaving = new AbortController();
  const connect = () => {
    const current = new WebSocket(address);
    socket = current;
    let heard = false;
    current.addEventListener("open", () => { onOpen?.(); });
    current.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      heard = true;
      if (typeof data === "string") onMessage(data);
    });
    current.addEventListener("close", ({ code, reason }) => {
      if (closed) return;
      failures = heard && code !== INTERNAL_ERROR ? 0 : failures + 1;
      onClose?.(code, reason);
      // onClose may close the socket for good: the wait then ends at once, and connects nothing.
      void scheduler.wait(Math.max(retryMs, Math.min(retryMs * 2 ** Math.max(failures - 1, 0), maxRetryMs)), leaving.signal).then(() => { if (!closed) connect(); });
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
      leaving.abort();
      socket.close(1000, "The client leaves");
    }
  };
}
