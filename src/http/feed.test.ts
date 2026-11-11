import { getEventListeners } from "node:events";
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
  /** Answers the last connection with a stream that the test writes, of this type. */
  const open = (type = "text/event-stream") => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const state = { cancelled: false };
    const body = new ReadableStream<Uint8Array>({ start: controller => { stream = controller; }, cancel: () => { state.cancelled = true; } });
    connections.at(-1)!.resolve(new Response(body, { headers: { "content-type": type } }));
    const encoder = new TextEncoder();
    return {
      write: (text: string) => { stream.enqueue(encoder.encode(text)); },
      writeBytes: (bytes: number[]) => { stream.enqueue(new Uint8Array(bytes)); },
      end: () => { stream.close(); },
      fail: (error: Error) => { stream.error(error); },
      /** Whether the feed let the connection go, without reading it to its end. */
      cancelled: () => state.cancelled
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

  test("a connection cut while the feed reads is an error, and the feed connects again, with the last id that it read", async () => {
    vi.useFakeTimers();
    const { connections, told, open } = setUp();
    const stream = open();
    stream.write("id: 8\ndata: a\n\n");
    await settle();
    stream.fail(new Error("connection reset"));
    await settle();
    await vi.advanceTimersByTimeAsync(1000);

    expect(told).toEqual(["open", "error: connection reset"]);
    expect(connections).toHaveLength(2);
    expect(new Headers(connections[1].init.headers).get("last-event-id")).toBe("8");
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
    for (const [status, again] of [[503, true], [500, true], [408, true], [429, true], [404, false], [401, false], [499, false], [302, false], [304, false]] as const) {
      const { connections, told } = setUp();
      // A 304 has no body: its problem is its status.
      connections[0].resolve(status === 304 ? new Response(null, { status }) : Response.json({ detail: `refused with ${status}` }, { status }));
      await settle();
      await vi.advanceTimersByTimeAsync(60_000);
      expect([status, told[0], connections.length > 1]).toEqual([status, status === 304 ? "error: HTTP 304" : `error: refused with ${status}`, again]);
    }
  });

  test("a 204 stops the feed, as the server says that it has no feed to give: the feed does not open, and does not connect again", async () => {
    vi.useFakeTimers();
    const { connections, told } = setUp();
    connections[0].resolve(new Response(null, { status: 204 }));
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(told).toEqual(["error: The server has no feed to give: HTTP 204"]);
    expect(connections).toHaveLength(1);
  });

  test("a feed without a body ends at once, and connects again", async () => {
    vi.useFakeTimers();
    const { connections, told } = setUp();
    connections[0].resolve(new Response(null, { headers: { "content-type": "text/event-stream" } }));
    await settle();
    await vi.advanceTimersByTimeAsync(1000);

    expect(told).toEqual(["open", "end"]);
    expect(connections).toHaveLength(2);
  });

  test("a body that is not text/event-stream stops the feed with a problem, and the feed lets its connection go; the type may have parameters, in any case", async () => {
    vi.useFakeTimers();
    for (const type of ["text/html", "", "application/json; charset=utf-8", "text/event-streams", "x-text/event-stream"]) {
      const { connections, told, open } = setUp();
      const stream = open(type);
      await settle();
      await vi.advanceTimersByTimeAsync(60_000);
      expect([told, connections.length, stream.cancelled()]).toEqual([[`error: The feed answers ${type || "no type"}, not text/event-stream`], 1, true]);
    }
    const bodiless = setUp();
    bodiless.connections[0].resolve(new Response(null));
    await settle();
    expect(bodiless.told).toEqual(["error: The feed answers no type, not text/event-stream"]);
    for (const type of ["Text/Event-Stream; charset=utf-8", "text/event-stream  ; charset=utf-8"]) {
      const { events, told, open } = setUp();
      open(type).write("data: a\n\n");
      await settle();
      expect([told, events]).toEqual([["open"], [event("a")]]);
    }
  });

  test("each connection reads its text from the start: an event or a line that the end of the last one cut is dropped, and a \\r at its end ends a line", async () => {
    vi.useFakeTimers();
    const { events, open } = setUp({ retryMs: 10 });
    const first = open();
    await settle();
    first.write("data: one\r\rdata: cut event\n\ndata: cut li");
    // The event of the blank line is given at once: the text that comes next says only whether its \r ends the line before.
    await settle();
    first.write("ne");
    first.end();
    await settle();
    await vi.advanceTimersByTimeAsync(10);
    const second = open();
    await settle();
    second.write("data: two\n\r");
    second.end();
    await settle();
    await vi.advanceTimersByTimeAsync(10);
    const third = open();
    third.write("data: three\n\ndata: dropped\n");
    third.end();
    await settle();

    expect(events.map(({ data }) => data)).toEqual(["one", "cut event", "two", "three"]);
  });

  test("a retry on the last line of a connection, which a \\r ends, sets the wait", async () => {
    vi.useFakeTimers();
    const { connections, open } = setUp();
    const stream = open();
    await settle();
    stream.write("retry: 300\r");
    stream.end();
    await settle();
    await vi.advanceTimersByTimeAsync(299);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(2);
  });

  test("an id and a retry of one connection count for the next ones", async () => {
    vi.useFakeTimers();
    const { connections, events, open } = setUp();
    const first = open();
    await settle();
    first.write("id: 5\nretry: 50\ndata: a\n\n");
    first.end();
    await settle();
    await vi.advanceTimersByTimeAsync(50);
    open().write("data: b\n\n");
    await settle();

    expect(new Headers(connections[1].init.headers).get("last-event-id")).toBe("5");
    expect(events).toEqual([event("a", "message", "5"), event("b", "message", "5")]);
  });

  test("an onEvent, an onOpen or an onClose that throws is reported, and the feed goes on: it reads on, on the same connection", async () => {
    vi.useFakeTimers();
    const connections: Connection[] = [];
    const reported: unknown[] = [];
    const events: string[] = [];
    followFeed((url, init = {}) => new Promise((resolve, reject) => { connections.push({ url, init, resolve, reject }); }), "/news", {
      onEvent: ({ data }) => {
        if (data === "bad") throw new Error("not JSON");
        events.push(data);
      },
      onOpen: () => { throw new Error("open fails"); },
      onClose: () => { throw new Error("close fails"); },
      reportError: error => { reported.push(error); }
    });
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const cancelled: boolean[] = [];
    const body = new ReadableStream<Uint8Array>({ start: controller => { stream = controller; }, cancel: () => { cancelled.push(true); } });
    connections[0].resolve(new Response(body, { headers: { "content-type": "text/event-stream" } }));
    await settle();
    stream.enqueue(new TextEncoder().encode("data: bad\n\ndata: good\n\n"));
    await settle();
    expect([events, connections.length, cancelled]).toEqual([["good"], 1, []]);

    stream.close();
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    expect(reported).toEqual([new Error("open fails"), new Error("not JSON"), new Error("close fails")]);
    expect(connections).toHaveLength(2);
  });

  test("without reportError, what a callback throws goes to the console", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const connections: Connection[] = [];
      followFeed((url, init = {}) => new Promise((resolve, reject) => { connections.push({ url, init, resolve, reject }); }), "/news", {
        onEvent: () => { throw new Error("not JSON"); }
      });
      const body = new ReadableStream<Uint8Array>({ start: controller => { controller.enqueue(new TextEncoder().encode("data: bad\n\n")); } });
      connections[0].resolve(new Response(body, { headers: { "content-type": "text/event-stream" } }));
      await settle();
      expect(error).toHaveBeenCalledWith(new Error("not JSON"));
    } finally {
      error.mockRestore();
    }
  });

  test("a wait that the feed or retryMs gives above maxRetryMs is kept: maxRetryMs caps only the waits that grow", async () => {
    vi.useFakeTimers();
    const { connections, open } = setUp({ maxRetryMs: 300 });
    const stream = open();
    await settle();
    stream.write("retry: 500\n\n");
    stream.end();
    await settle();
    await vi.advanceTimersByTimeAsync(499);
    expect(connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(2);
    connections[1].reject(new TypeError("fetch failed"));
    await settle();
    await vi.advanceTimersByTimeAsync(499);
    expect(connections).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(connections).toHaveLength(3);

    const slow = setUp({ retryMs: 400, maxRetryMs: 300 });
    slow.connections[0].reject(new TypeError("fetch failed"));
    await settle();
    await vi.advanceTimersByTimeAsync(399);
    expect(slow.connections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(slow.connections).toHaveLength(2);
  });

  test("each wait lets go of the signal of the feed once it ends: the feed holds no listener of its waits", async () => {
    vi.useFakeTimers();
    const { connections, open } = setUp();
    for (let wait = 0; wait < 3; wait++) {
      open().end();
      await settle();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(connections).toHaveLength(4);
    expect(getEventListeners(connections[3].init.signal!, "abort")).toHaveLength(0);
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
    connections[0].resolve(new Response(body, { headers: { "content-type": "text/event-stream" } }));
    await settle();

    expect(events).toEqual(["a"]);
  });
});
