import type { Fetcher } from "../di/Fetcher.js";
import { failureOf } from "./failureOf.js";

/** A server-sent event: its name, "message" when the feed gives none; its data, its lines joined by line breaks; and the last id of the feed. */
export type ServerEvent = { readonly event: string; readonly data: string; readonly id: string };

export type FeedOptions = {
  /** Each event, as it comes. */
  readonly onEvent: (event: ServerEvent) => void;
  /** The feed answers: at the first connection, and at each one after. A feed of a context starts with its state again. */
  readonly onOpen?: () => void;
  /**
   * The connection ended: with its error, the refusal of the server or a network that fails, or none when the feed ended. The feed
   * connects again, but after a refusal that the client has to fix, a 4xx other than 408 and 429: then it stops.
   */
  readonly onClose?: (error?: Error) => void;
  /** The request: a GET by default; a POST with its body and its headers, which an EventSource cannot send. */
  readonly init?: RequestInit;
  /** How long the feed waits before it connects again, in milliseconds: 1 s by default, or what the feed says (retry). */
  readonly retryMs?: number;
  /** A connection that fails waits twice as long as the one before, up to this, in milliseconds: 30 s by default. */
  readonly maxRetryMs?: number;
};

/** A feed that an adapter follows, until it closes it. */
export type Feed = { close(): void };

/** A refusal after which the feed tries again: the server may answer later. Another 4xx is for the client to fix. */
const RETRIED = new Set([408, 429]);

/**
 * Reads the text of a feed as server-sent events, as the norm of HTML says: a line ends at `\r\n`, `\r` or `\n`; a blank line dispatches
 * the event; a line that starts with ":" is a comment, a field without a name that counts for nothing; `data` lines join with a line break, `event` names the event, `id` sets the last id,
 * `retry` the wait, and an event without data is not dispatched.
 */
class EventReader {
  private rest = "";
  private name = "";
  private data: string[] = [];
  private nextId = "";
  /** The last id that the feed gave, which a new connection sends in Last-Event-ID. */
  lastId = "";

  constructor(private readonly dispatch: (event: ServerEvent) => void, private readonly retry: (ms: number) => void) {}

  read(text: string): void {
    this.rest += text;
    for (;;) {
      const end = this.rest.search(/[\r\n]/);
      // A \r at the end may start a \r\n: the next text tells.
      if (end < 0 || (this.rest[end] === "\r" && end === this.rest.length - 1)) return;
      const line = this.rest.slice(0, end);
      this.rest = this.rest.slice(this.rest.startsWith("\r\n", end) ? end + 2 : end + 1);
      this.line(line);
    }
  }

  private line(line: string): void {
    if (line === "") {
      this.lastId = this.nextId;
      if (this.data.length > 0) this.dispatch({ event: this.name || "message", data: this.data.join("\n"), id: this.lastId });
      this.name = "";
      this.data = [];
      return;
    }
    // A field without a colon has no value.
    const [field, ...after] = line.split(":");
    const value = after.join(":").replace(/^ /, "");
    if (field === "event") this.name = value;
    else if (field === "data") this.data.push(value);
    else if (field === "id" && !value.includes("\0")) this.nextId = value;
    else if (field === "retry" && /^\d+$/.test(value)) this.retry(Number(value));
  }
}

const errorOf = (error: unknown) => error instanceof Error ? error : new Error(String(error));

/**
 * Follows a feed of server-sent events, through the Fetcher of the frontend, until `close`: what `EventSource` does, with the request that
 * the adapter writes. It gives each event, says when the feed answers and when its connection ends, and connects again: after a feed
 * that ends, as when the backend stops, it waits `retryMs`; after a connection that fails, twice as long each time, up to `maxRetryMs`.
 * Each new connection sends the last id of the feed in Last-Event-ID. Once closed, it tells nothing more.
 */
export function followFeed(fetcher: Fetcher, url: string, { onEvent, onOpen, onClose, init = {}, retryMs = 1000, maxRetryMs = 30_000 }: FeedOptions): Feed {
  const closed = new AbortController();
  // Once closed, the feed tells nothing more: an event of the text that it reads, or the end of its connection.
  const told = (tell: () => void) => { if (!closed.signal.aborted) tell(); };
  let retry = retryMs;
  let failures = 0;
  const reader = new EventReader(event => { told(() => { onEvent(event); }); }, ms => { retry = ms; });

  /** One connection: whether to connect again. */
  const connect = async (): Promise<boolean> => {
    const headers = new Headers(init.headers);
    if (reader.lastId !== "") headers.set("last-event-id", reader.lastId);
    let response: Response;
    try {
      response = await fetcher(url, { ...init, headers, signal: closed.signal });
    } catch (error) {
      failures++;
      told(() => { onClose?.(errorOf(error)); });
      return true;
    }
    if (!response.ok) {
      failures++;
      const failure = await failureOf(response);
      told(() => { onClose?.(failure); });
      return response.status >= 500 || RETRIED.has(response.status);
    }
    failures = 0;
    told(() => { onOpen?.(); });
    const body = response.body?.getReader();
    const decoder = new TextDecoder();
    try {
      for (let chunk = await body?.read(); chunk !== undefined && !chunk.done; chunk = await body?.read()) reader.read(decoder.decode(chunk.value, { stream: true }));
    } catch (error) {
      told(() => { onClose?.(errorOf(error)); });
      return true;
    }
    told(() => { onClose?.(); });
    return true;
  };

  /** Waits before the next connection: whether to connect, false once the feed closes meanwhile. */
  const pause = (ms: number) => new Promise<boolean>(resolve => {
    const timer = setTimeout(() => { resolve(true); }, ms);
    closed.signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });

  void (async () => {
    while (await connect() && !closed.signal.aborted && await pause(Math.min(retry * 2 ** Math.max(failures - 1, 0), maxRetryMs)));
  })();
  return { close: () => { closed.abort(); } };
}
