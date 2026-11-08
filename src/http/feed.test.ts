import { afterEach, describe, expect, test, vi } from "vitest";
import type { Fetcher } from "../di/Fetcher.js";
import { followFeed, type ServerEvent } from "./feed.js";

/** A connection that the feed opened: what it asked, and how the test answers it. */
type Connection = { readonly url: string; readonly init: RequestInit; resolve(response: Response): void; reject(error: unknown): void };

/** A server whose test answers each connection, and the feed that follows it, with what it told. */
function setUp(options: { retryMs?: number; maxRetryMs?: number; init?: RequestInit } = {}) {
  const connections: Connection[] = [];
  const fetcher: Fetcher = (url, init = {}) => new Promise((resolve, reject) => { connections.push({ url, init, resolve, reject }); });
  const told: string[] = [];
  const events: ServerEvent[] = [];
  const feed = followFeed(fetcher, "/news", {
    ...options,
    onEvent: event => { events.push(event); },
    onOpen: () => { told.push("open"); },
    onClose: error => { told.push(error === undefined ? "end" : `error: ${error.message}`); }
  });
  /** Answers the last connection with a stream that the test writes. */
  const open = () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: controller => { stream = controller; } });
    connections.at(-1)!.resolve(new Response(body, { headers: { "content-type": "text/event-stream" } }));
    const encoder = new TextEncoder();
    return {
      write: (text: string) => { stream.enqueue(encoder.encode(text)); },
      writeBytes: (bytes: number[]) => { stream.enqueue(new Uint8Array(bytes)); },
      end: () => { stream.close(); },
      fail: (error: Error) => { stream.error(error); }
    };
  };
  return { connections, told, events, feed, open };
}

/** Lets the feed read what came: the promises and the streams, without the time of the waits. */
const settle = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };
const event = (data: string, name = "message", id = "") => ({ event: name, data, id });

afterEach(() => { vi.useRealTimers(); });

describe("followFeed", () => {
  test("asks for the feed with a GET of its address, through the Fetcher, and gives each event as it comes: its name, its data, and the last id", async () => {
    const { connections, told, events, open } = setUp();
    expect(connections.map(({ url, init }) => [url, init.method])).toEqual([["/news", undefined]]);
    const stream = open();
    await settle();
    stream.write("event: snapshot\ndata: {\"models\":[]}\n\n");
    stream.write("data: first\ndata: second\nid: 7\n\n");
    await settle();

    expect(told).toEqual(["open"]);
    expect(events).toEqual([event("{\"models\":[]}", "snapshot"), event("first\nsecond", "message", "7")]);
  });

  test("reads the lines as the norm says: \\r\\n, \\r or \\n ends one, a comment is left out, one space after the colon goes, a field without a colon has no value", async () => {
    const { events, open } = setUp();
    const stream = open();
    await settle();
    stream.write(": keep-alive\r\nevent:named\rdata:  two spaces\r\ndata\ndata:no:space here\nunknown: field\n\n");
    // A text that a chunk cuts anywhere, even between \r and \n.
    for (const piece of ["da", "ta: cut", "\r", "\ndata: more\r", "\n", "\r\n"]) {
      stream.write(piece);
      await settle();
    }
    await settle();

    expect(events).toEqual([event(" two spaces\n\nno:space here", "named"), event("cut\nmore")]);
  });

  test("an event without data is not given, but its id counts; an id with a null character does not; the id stays from one event to the next", async () => {
    const { events, open } = setUp();
    const stream = open();
    await settle();
    stream.write("event: nothing\nid: 3\n\ndata: a\n\nid: 4\0\ndata: b\n\n");
    await settle();

    expect(events).toEqual([event("a", "message", "3"), event("b", "message", "3")]);
  });

  test("a text whose UTF-8 a chunk cuts is read whole", async () => {
    const { events, open } = setUp();
    const stream = open();
    await settle();
    const bytes = [...new TextEncoder().encode("data: é\n\n")];
    stream.writeBytes(bytes.slice(0, 7));
    await settle();
    stream.writeBytes(bytes.slice(7));
    await settle();

    expect(events).toEqual([event("é")]);
  });

  test("a feed that ends connects again after 1 s, with the last id in Last-Event-ID, and the headers and the body of the request", async () => {
    vi.useFakeTimers();
    const init = { method: "POST", headers: { authorization: "Bearer key" }, body: "{}" };
    const { connections, told, open } = setUp({ init });
    const stream = open();
    await settle();
    stream.write("id: 12\ndata: a\n\n");
    stream.end();
    await settle();
    expect(told).toEqual(["open", "end"]);

    await vi.advanceTimersByTimeAsync(999);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(2);
    const { method, body, headers } = connections[1].init;
    expect([method, body, new Headers(headers).get("authorization"), new Headers(headers).get("last-event-id")]).toEqual(["POST", "{}", "Bearer key", "12"]);
    expect(new Headers(connections[0].init.headers).has("last-event-id")).toBe(false);
  });

  test("the retry of the feed sets the wait; one that is not a number changes nothing, nor another field", async () => {
    vi.useFakeTimers();
    const { connections, open } = setUp();
    const stream = open();
    await settle();
    stream.write("retry: 250\nretry: soon\nretry: x5\nretry: 5x\nother: 5\n\n");
    stream.end();
    await settle();

    await vi.advanceTimersByTimeAsync(249);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(2);
  });

  test("a connection that fails waits twice as long as the one before, up to the most; one that answers starts again from the first wait", async () => {
    vi.useFakeTimers();
    const { connections, told, open } = setUp({ retryMs: 100, maxRetryMs: 300 });
    const waits: number[] = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      connections.at(-1)!.reject(new TypeError("fetch failed"));
      await settle();
      const before = connections.length;
      let waited = 0;
      while (connections.length === before) {
        await vi.advanceTimersByTimeAsync(10);
        waited += 10;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([100, 200, 300, 300]);
    expect(told).toEqual(["error: fetch failed", "error: fetch failed", "error: fetch failed", "error: fetch failed"]);

    const stream = open();
    await settle();
    stream.end();
    await settle();
    await vi.advanceTimersByTimeAsync(99);
    expect(connections).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(6);
  });

  test("a connection cut while the feed reads is an error, and the feed connects again", async () => {
    vi.useFakeTimers();
    const { connections, told, open } = setUp();
    open().fail(new Error("connection reset"));
    await settle();
    await vi.advanceTimersByTimeAsync(1000);

    expect(told).toEqual(["open", "error: connection reset"]);
    expect(connections).toHaveLength(2);
  });

  test("a failure that is not an Error is one, with its text", async () => {
    const { told, connections } = setUp();
    connections[0].reject("offline");
    await settle();
    expect(told).toEqual(["error: offline"]);
  });

  test("refusals in a row wait twice as long each time", async () => {
    vi.useFakeTimers();
    const { connections } = setUp({ retryMs: 100 });
    connections[0].resolve(Response.json({ detail: "busy" }, { status: 503 }));
    await settle();
    await vi.advanceTimersByTimeAsync(100);
    expect(connections).toHaveLength(2);
    connections[1].resolve(Response.json({ detail: "busy" }, { status: 503 }));
    await settle();
    await vi.advanceTimersByTimeAsync(199);
    expect(connections).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(3);
  });

  test("a refusal of the server is an error with its problem: the feed tries again after a 5xx, a 408 or a 429, and stops after another 4xx", async () => {
    vi.useFakeTimers();
    for (const [status, again] of [[503, true], [500, true], [408, true], [429, true], [404, false], [401, false], [499, false]] as const) {
      const { connections, told } = setUp();
      connections[0].resolve(Response.json({ detail: `refused with ${status}` }, { status }));
      await settle();
      await vi.advanceTimersByTimeAsync(60_000);
      expect([status, told[0], connections.length > 1]).toEqual([status, `error: refused with ${status}`, again]);
    }
  });

  test("a feed without a body ends at once, and connects again", async () => {
    vi.useFakeTimers();
    const { connections, told } = setUp();
    connections[0].resolve(new Response(null, { status: 204 }));
    await settle();
    await vi.advanceTimersByTimeAsync(1000);

    expect(told).toEqual(["open", "end"]);
    expect(connections).toHaveLength(2);
  });

  test("close aborts the connection, and the feed tells nothing more: not the end of its connection, nor an event, and it does not connect again", async () => {
    vi.useFakeTimers();
    const { connections, told, events, feed, open } = setUp();
    const stream = open();
    await settle();
    stream.write("data: a\n\n");
    await settle();

    feed.close();
    expect(connections[0].init.signal?.aborted).toBe(true);
    stream.write("data: b\n\n");
    stream.end();
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);

    expect([told, events, connections.length]).toEqual([["open"], [event("a")], 1]);
  });

  test("close while the feed waits stops the wait; close while it connects, or reads, tells nothing of the abort", async () => {
    vi.useFakeTimers();
    const waiting = setUp();
    waiting.open().end();
    await settle();
    waiting.feed.close();
    // The wait leaves no timer behind.
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect([waiting.told, waiting.connections.length]).toEqual([["open", "end"], 1]);

    const connecting = setUp();
    connecting.feed.close();
    connecting.connections[0].reject(new DOMException("aborted", "AbortError"));
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect([connecting.told, connecting.connections.length]).toEqual([[], 1]);

    const refused = setUp();
    refused.feed.close();
    refused.connections[0].resolve(Response.json({ detail: "busy" }, { status: 503 }));
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect([refused.told, refused.connections.length]).toEqual([[], 1]);

    const reading = setUp();
    const stream = reading.open();
    await settle();
    reading.feed.close();
    stream.fail(new DOMException("aborted", "AbortError"));
    await settle();
    expect(reading.told).toEqual(["open"]);
  });

  test("an event that closes the feed is the last one given, even with others in the same text", async () => {
    const connections: Connection[] = [];
    const events: string[] = [];
    const feed = followFeed((url, init = {}) => new Promise((resolve, reject) => { connections.push({ url, init, resolve, reject }); }), "/news", {
      onEvent: ({ data }) => {
        events.push(data);
        feed.close();
      }
    });
    const body = new ReadableStream<Uint8Array>({ start: controller => { controller.enqueue(new TextEncoder().encode("data: a\n\ndata: b\n\n")); } });
    connections[0].resolve(new Response(body));
    await settle();

    expect(events).toEqual(["a"]);
  });
});
