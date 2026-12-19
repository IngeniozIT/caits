import type { Fetcher } from "../di/Fetcher.js";
import { reportToConsole, type ReportError } from "../messaging/ReportError.js";
import { ROOMS_ENDED } from "../messaging/sse.js";
import { systemScheduler, type Scheduler } from "../time/Scheduler.js";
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
   * connects again, but it stops after a refusal that the client has to fix, a status under 500 that is not a success, other than 408
   * and 429; after a 204, which says that the server has no feed to give; after a body that is not text/event-stream; and after a stream
   * whose last room ended, which the comment `rooms-ended` says (Rooms).
   */
  readonly onClose?: (error?: Error) => void;
  /** The request: a GET by default; a POST with its body and its headers, which an EventSource cannot send. */
  readonly init?: RequestInit;
  /** How long the feed waits before it connects again, in milliseconds: 1 s by default, or what the feed says (retry). */
  readonly retryMs?: number;
  /**
   * A connection that fails waits twice as long as the one before, up to this, in milliseconds: 30 s by default. It caps only the waits
   * that grow: a wait never gets shorter than `retryMs`, or the retry of the feed.
   */
  readonly maxRetryMs?: number;
  /** Reports what onEvent, onOpen or onClose throws: the feed goes on, as an EventSource does. The console by default. */
  readonly reportError?: ReportError;
  /** The time of the waits between two connections: that of the computer by default; a test gives a FakeScheduler. */
  readonly scheduler?: Scheduler;
};

/** A feed that an adapter follows, until it closes it. */
export type Feed = { close(): void };

/** A refusal after which the feed tries again: the server may answer later. Another 4xx is for the client to fix. */
const RETRIED = new Set([408, 429]);

/** The status of a server that has no feed to give: the feed stops, as an EventSource does. */
const NO_CONTENT = 204;

/** The media type of a feed, without its parameters, in any case. */
const EVENT_STREAM = /^text\/event-stream\s*(?:;|$)/i;

/**
 * Reads the text of one connection of a feed as server-sent events, as the norm of HTML says: a line ends at `\r\n`, `\r` or `\n`; a
 * blank line dispatches the event; a line that starts with ":" is a comment, a field without a name that counts for nothing but the
 * comment `rooms-ended`, which ends the feed once its connection ends; `data` lines join with a line break, `event` names the event, `id`
 * sets the last id, `retry` the wait, and an event without data is not dispatched. Each connection gets a reader of its own: the event or
 * the line that the end of a connection cuts is dropped.
 */
class EventReader {
  private rest = "";
  private name = "";
  private data: string[] = [];
  private nextId: string;

  /** The feed keeps the last id and the wait from one connection to the next: the reader starts from them, and sets them. */
  constructor(private readonly feed: { lastId: string; retry: number; roomsEnded: boolean }, private readonly dispatch: (event: ServerEvent) => void) {
    this.nextId = feed.lastId;
  }

  /** The end of the text: a \r at its end ends a line, as no \n can follow it. */
  end(): void {
    if (this.rest.endsWith("\r")) this.read("\n");
  }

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
      this.feed.lastId = this.nextId;
      if (this.data.length > 0) this.dispatch({ event: this.name || "message", data: this.data.join("\n"), id: this.nextId });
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
    else if (field === "retry" && /^\d+$/.test(value)) this.feed.retry = Number(value);
    else if (field === "" && value === ROOMS_ENDED) this.feed.roomsEnded = true;
  }
}

const errorOf = (error: unknown) => error instanceof Error ? error : new Error(String(error));

/**
 * Follows a feed of server-sent events, through the Fetcher of the frontend, until `close`: what `EventSource` does, with the request that
 * the adapter writes. It gives each event, says when the feed answers and when its connection ends, and connects again: after a feed
 * that ends, as when the backend stops, it waits `retryMs`; after a connection that fails, twice as long each time, up to `maxRetryMs`.
 * It stops after a refusal that the client has to fix, after a 204, after a body that is not text/event-stream, and after a stream whose
 * last room ended: the answer that it follows is whole, and a new connection would ask for it again, as a POST. Each new connection
 * sends the last id of the feed in Last-Event-ID. What onEvent, onOpen or onClose throws is reported, and the feed goes on. Once closed,
 * it tells nothing more.
 */
export function followFeed(fetcher: Fetcher, url: string, { onEvent, onOpen, onClose, init = {}, retryMs = 1000, maxRetryMs = 30_000, reportError = reportToConsole, scheduler = systemScheduler }: FeedOptions): Feed {
  const closed = new AbortController();
  // Once closed, the feed tells nothing more: an event of the text that it reads, or the end of its connection. What the adapter throws
  // is its own failure: the feed reads on.
  const told = (tell: () => void) => {
    if (closed.signal.aborted) return;
    try {
      tell();
    } catch (error) {
      reportError(error);
    }
  };
  /**
   * What one connection tells the next: the last id of the feed, which it sends in Last-Event-ID, the wait, which the feed may set, and
   * whether the last room of the stream ended: no connection comes next.
   */
  const feed = { lastId: "", retry: retryMs, roomsEnded: false };
  let failures = 0;

  /** One connection: whether to connect again. */
  const connect = async (): Promise<boolean> => {
    const headers = new Headers(init.headers);
    if (feed.lastId !== "") headers.set("last-event-id", feed.lastId);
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
    if (response.status === NO_CONTENT) {
      told(() => { onClose?.(new Error(`The server has no feed to give: HTTP ${NO_CONTENT}`)); });
      return false;
    }
    const type = response.headers.get("content-type") ?? "";
    if (!EVENT_STREAM.test(type)) {
      void response.body?.cancel();
      told(() => { onClose?.(new Error(`The feed answers ${type || "no type"}, not text/event-stream`)); });
      return false;
    }
    failures = 0;
    told(() => { onOpen?.(); });
    const reader = new EventReader(feed, event => { told(() => { onEvent(event); }); });
    const body = response.body?.getReader();
    const decoder = new TextDecoder();
    try {
      for (let chunk = await body?.read(); chunk !== undefined && !chunk.done; chunk = await body?.read()) reader.read(decoder.decode(chunk.value, { stream: true }));
    } catch (error) {
      told(() => { onClose?.(errorOf(error)); });
      return true;
    }
    reader.end();
    told(() => { onClose?.(); });
    return true;
  };

  /** Waits before the next connection: whether to connect, false once the feed closes meanwhile. */
  const pause = async (ms: number) => {
    await scheduler.wait(ms, closed.signal);
    return !closed.signal.aborted;
  };

  /** The wait before the next connection: twice as long at each failure in a row, up to maxRetryMs, but never under the retry. */
  const wait = () => Math.max(feed.retry, Math.min(feed.retry * 2 ** Math.max(failures - 1, 0), maxRetryMs));

  void (async () => {
    while (await connect() && !feed.roomsEnded && !closed.signal.aborted && await pause(wait()));
  })();
  return { close: () => { closed.abort(); } };
}
