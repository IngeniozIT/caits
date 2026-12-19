import { getEventListeners } from "node:events";
import { describe, expect, test, vi } from "vitest";
import type { Fetcher } from "../di/Fetcher.js";
import { ROOMS_ENDED, sseComment } from "../messaging/sse.js";
import { FakeScheduler } from "../testing/shared/FakeScheduler.js";
import { flushPromises } from "../testing/shared/time.js";
import { followFeed, type ServerEvent } from "./feed.js";

/** A connection that the feed opened: what it asked, and how the test answers it. */
type Connection = { readonly url: string; readonly init: RequestInit; resolve(response: Response): void; reject(error: unknown): void };

/** A server whose test answers each connection, and the feed that follows it, with what it told. */
function setUp(options: { retryMs?: number; maxRetryMs?: number; init?: RequestInit } = {}) {
  const connections: Connection[] = [];
  const fetcher: Fetcher = (url, init = {}) => new Promise((resolve, reject) => { connections.push({ url, init, resolve, reject }); });
  const told: string[] = [];
  const events: ServerEvent[] = [];
  const scheduler = new FakeScheduler();
  const feed = followFeed(fetcher, "/news", {
    ...options,
    scheduler,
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
  return { connections, told, events, feed, open, scheduler };
}

const event = (data: string, name = "message", id = "") => ({ event: name, data, id });

describe("followFeed", () => {
  test("asks for the feed with a GET of its address, through the Fetcher, and gives each event as it comes: its name, its data, and the last id", async () => {
    const { connections, told, events, open } = setUp();
    expect(connections.map(({ url, init }) => [url, init.method])).toEqual([["/news", undefined]]);
    const stream = open();
    await flushPromises();
    stream.write("event: snapshot\ndata: {\"models\":[]}\n\n");
    stream.write("data: first\ndata: second\nid: 7\n\n");
    await flushPromises();

    expect(told).toEqual(["open"]);
    expect(events).toEqual([event("{\"models\":[]}", "snapshot"), event("first\nsecond", "message", "7")]);
  });

  test("reads the lines as the norm says: \\r\\n, \\r or \\n ends one, a comment is left out, one space after the colon goes, a field without a colon has no value", async () => {
    const { events, open } = setUp();
    const stream = open();
    await flushPromises();
    stream.write(": keep-alive\r\nevent:named\rdata:  two spaces\r\ndata\ndata:no:space here\nunknown: field\n\n");
    // A text that a chunk cuts anywhere, even between \r and \n.
    for (const piece of ["da", "ta: cut", "\r", "\ndata: more\r", "\n", "\r\n"]) {
      stream.write(piece);
      await flushPromises();
    }
    await flushPromises();

    expect(events).toEqual([event(" two spaces\n\nno:space here", "named"), event("cut\nmore")]);
  });

  test("an event without data is not given, but its id counts; an id with a null character does not; the id stays from one event to the next", async () => {
    const { events, open } = setUp();
    const stream = open();
    await flushPromises();
    stream.write("event: nothing\nid: 3\n\ndata: a\n\nid: 4\0\ndata: b\n\n");
    await flushPromises();

    expect(events).toEqual([event("a", "message", "3"), event("b", "message", "3")]);
  });

  test("a text whose UTF-8 a chunk cuts is read whole", async () => {
    const { events, open } = setUp();
    const stream = open();
    await flushPromises();
    const bytes = [...new TextEncoder().encode("data: é\n\n")];
    stream.writeBytes(bytes.slice(0, 7));
    await flushPromises();
    stream.writeBytes(bytes.slice(7));
    await flushPromises();

    expect(events).toEqual([event("é")]);
  });

  test("a feed that ends connects again after 1 s, with the last id in Last-Event-ID, and the headers and the body of the request", async () => {
    const init = { method: "POST", headers: { authorization: "Bearer key" }, body: "{}" };
    const { connections, told, open, scheduler } = setUp({ init });
    const stream = open();
    await flushPromises();
    stream.write("id: 12\ndata: a\n\n");
    stream.end();
    await flushPromises();
    expect(told).toEqual(["open", "end"]);

    await scheduler.advance(999);
    expect(connections).toHaveLength(1);
    await scheduler.advance(1);
    expect(connections).toHaveLength(2);
    const { method, body, headers } = connections[1].init;
    expect([method, body, new Headers(headers).get("authorization"), new Headers(headers).get("last-event-id")]).toEqual(["POST", "{}", "Bearer key", "12"]);
    expect(new Headers(connections[0].init.headers).has("last-event-id")).toBe(false);
  });

  test("a stream whose last room ended ends the feed: it tells the end of its connection, and does not ask again for the answer that it followed", async () => {
    const { connections, told, events, open, scheduler } = setUp({ init: { method: "POST", body: "{}" } });
    const stream = open();
    await flushPromises();
    stream.write(`event: finished\ndata: done\n\n${sseComment(ROOMS_ENDED)}`);
    stream.end();
    await flushPromises();
    await scheduler.advance(60_000);

    expect([told, events, connections.length]).toEqual([["open", "end"], [event("done", "finished")], 1]);
  });

  test("another comment, or another field with the same text, does not end the feed: it connects again", async () => {
    const { connections, open, scheduler } = setUp();
    const stream = open();
    await flushPromises();
    stream.write(": keep-alive\n\nunknown: rooms-ended\ndata: rooms-ended\n\n");
    stream.end();
    await flushPromises();
    await scheduler.advance(1000);

    expect(connections).toHaveLength(2);
  });

  test("the retry of the feed sets the wait; one that is not a number changes nothing, nor another field", async () => {
    const { connections, open, scheduler } = setUp();
    const stream = open();
    await flushPromises();
    stream.write("retry: 250\nretry: soon\nretry: x5\nretry: 5x\nother: 5\n\n");
    stream.end();
    await flushPromises();

    await scheduler.advance(249);
    expect(connections).toHaveLength(1);
    await scheduler.advance(1);
    expect(connections).toHaveLength(2);
  });

  test("a connection that fails waits twice as long as the one before, up to the most", async () => {
    const { connections, told, scheduler } = setUp({ retryMs: 100, maxRetryMs: 300 });
    const waits: number[] = [];
    for (let attempt = 0; attempt < 4; attempt++) {
      connections.at(-1)!.reject(new TypeError("fetch failed"));
      await flushPromises();
      const before = connections.length;
      let waited = 0;
      while (connections.length === before) {
        await scheduler.advance(10);
        waited += 10;
      }
      waits.push(waited);
    }
    expect(waits).toEqual([100, 200, 300, 300]);
    expect(told).toEqual(["error: fetch failed", "error: fetch failed", "error: fetch failed", "error: fetch failed"]);
  });

  test("a connection that answers starts the waits again from the first one", async () => {
    const { connections, open, scheduler } = setUp({ retryMs: 100, maxRetryMs: 300 });
    connections[0].reject(new TypeError("fetch failed"));
    await flushPromises();
    await scheduler.advance(100);
    connections[1].reject(new TypeError("fetch failed"));
    await flushPromises();
    await scheduler.advance(200);
    const stream = open();
    await flushPromises();
    stream.end();
    await flushPromises();

    await scheduler.advance(99);
    expect(connections).toHaveLength(3);
    await scheduler.advance(1);
    expect(connections).toHaveLength(4);
  });

  test("a connection cut while the feed reads is an error, and the feed connects again, with the last id that it read", async () => {
    const { connections, told, open, scheduler } = setUp();
    const stream = open();
    stream.write("id: 8\ndata: a\n\n");
    await flushPromises();
    stream.fail(new Error("connection reset"));
    await flushPromises();
    await scheduler.advance(1000);

    expect(told).toEqual(["open", "error: connection reset"]);
    expect(connections).toHaveLength(2);
    expect(new Headers(connections[1].init.headers).get("last-event-id")).toBe("8");
  });

  test("a failure that is not an Error is one, with its text", async () => {
    const { told, connections } = setUp();
    connections[0].reject("offline");
    await flushPromises();
    expect(told).toEqual(["error: offline"]);
  });

  test("refusals in a row wait twice as long each time", async () => {
    const { connections, scheduler } = setUp({ retryMs: 100 });
    connections[0].resolve(Response.json({ detail: "busy" }, { status: 503 }));
    await flushPromises();
    await scheduler.advance(100);
    expect(connections).toHaveLength(2);
    connections[1].resolve(Response.json({ detail: "busy" }, { status: 503 }));
    await flushPromises();
    await scheduler.advance(199);
    expect(connections).toHaveLength(2);
    await scheduler.advance(1);
    expect(connections).toHaveLength(3);
  });

  test.for([
    ["an unavailable server", 503],
    ["an error of the server", 500],
    ["a request that took too long", 408],
    ["too many requests", 429]
  ] as const)("tries again after a refusal that the server may lift: %s, an error with its problem", async ([, status]) => {
    const { connections, told, scheduler } = setUp();
    connections[0].resolve(Response.json({ detail: `refused with ${status}` }, { status }));
    await flushPromises();
    await scheduler.advance(60_000);

    expect([told[0], connections.length]).toEqual([`error: refused with ${status}`, 2]);
  });

  test.for([
    ["a resource that is not found", 404],
    ["a client that is not known", 401],
    ["another refusal of the client", 499],
    ["a redirection", 302]
  ] as const)("stops after a refusal that the client has to fix: %s, an error with its problem", async ([, status]) => {
    const { connections, told, scheduler } = setUp();
    connections[0].resolve(Response.json({ detail: `refused with ${status}` }, { status }));
    await flushPromises();
    await scheduler.advance(60_000);

    expect([told, connections.length]).toEqual([[`error: refused with ${status}`], 1]);
  });

  test("stops after a response that says the feed did not change: its problem is its status", async () => {
    const { connections, told, scheduler } = setUp();
    // A 304 has no body.
    connections[0].resolve(new Response(null, { status: 304 }));
    await flushPromises();
    await scheduler.advance(60_000);

    expect([told, connections.length]).toEqual([["error: HTTP 304"], 1]);
  });

  test("a response without content stops the feed, as the server says that it has no feed to give: the feed does not open, and does not connect again", async () => {
    const { connections, told, scheduler } = setUp();
    connections[0].resolve(new Response(null, { status: 204 }));
    await flushPromises();
    await scheduler.advance(60_000);

    expect(told).toEqual(["error: The server has no feed to give: HTTP 204"]);
    expect(connections).toHaveLength(1);
  });

  test("a feed without a body ends at once, and connects again", async () => {
    const { connections, told, scheduler } = setUp();
    connections[0].resolve(new Response(null, { headers: { "content-type": "text/event-stream" } }));
    await flushPromises();
    await scheduler.advance(1000);

    expect(told).toEqual(["open", "end"]);
    expect(connections).toHaveLength(2);
  });

  test.for(["text/html", "", "application/json; charset=utf-8", "text/event-streams", "x-text/event-stream"])("stops the feed with a problem, and lets its connection go, when the body is not a feed: the type '%s'", async type => {
    const { connections, told, open, scheduler } = setUp();
    const stream = open(type);
    await flushPromises();
    await scheduler.advance(60_000);

    expect([told, connections.length, stream.cancelled()]).toEqual([[`error: The feed answers ${type || "no type"}, not text/event-stream`], 1, true]);
  });

  test("stops the feed with a problem when the response has no body and no type", async () => {
    const { connections, told } = setUp();
    connections[0].resolve(new Response(null));
    await flushPromises();

    expect(told).toEqual(["error: The feed answers no type, not text/event-stream"]);
  });

  test.for(["Text/Event-Stream; charset=utf-8", "text/event-stream  ; charset=utf-8"])("reads a feed whose type has parameters, in any case: %s", async type => {
    const { events, told, open } = setUp();
    open(type).write("data: a\n\n");
    await flushPromises();

    expect([told, events]).toEqual([["open"], [event("a")]]);
  });

  test("each connection reads its text from the start: an event or a line that the end of the last one cut is dropped, and a \\r at its end ends a line", async () => {
    const { events, open, scheduler } = setUp({ retryMs: 10 });
    const first = open();
    await flushPromises();
    first.write("data: one\r\rdata: cut event\n\ndata: cut li");
    // The event of the blank line is given at once: the text that comes next says only whether its \r ends the line before.
    await flushPromises();
    first.write("ne");
    first.end();
    await flushPromises();
    await scheduler.advance(10);
    const second = open();
    await flushPromises();
    second.write("data: two\n\r");
    second.end();
    await flushPromises();
    await scheduler.advance(10);
    const third = open();
    third.write("data: three\n\ndata: dropped\n");
    third.end();
    await flushPromises();

    expect(events.map(({ data }) => data)).toEqual(["one", "cut event", "two", "three"]);
  });

  test("a retry on the last line of a connection, which a \\r ends, sets the wait", async () => {
    const { connections, open, scheduler } = setUp();
    const stream = open();
    await flushPromises();
    stream.write("retry: 300\r");
    stream.end();
    await flushPromises();
    await scheduler.advance(299);
    expect(connections).toHaveLength(1);
    await scheduler.advance(1);
    expect(connections).toHaveLength(2);
  });

  test("an id and a retry of one connection count for the next ones", async () => {
    const { connections, events, open, scheduler } = setUp();
    const first = open();
    await flushPromises();
    first.write("id: 5\nretry: 50\ndata: a\n\n");
    first.end();
    await flushPromises();
    await scheduler.advance(50);
    open().write("data: b\n\n");
    await flushPromises();

    expect(new Headers(connections[1].init.headers).get("last-event-id")).toBe("5");
    expect(events).toEqual([event("a", "message", "5"), event("b", "message", "5")]);
  });

  test("an onEvent, an onOpen or an onClose that throws is reported, and the feed goes on: it reads on, on the same connection", async () => {
    const connections: Connection[] = [];
    const reported: unknown[] = [];
    const events: string[] = [];
    const scheduler = new FakeScheduler();
    followFeed((url, init = {}) => new Promise((resolve, reject) => { connections.push({ url, init, resolve, reject }); }), "/news", {
      scheduler,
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
    await flushPromises();
    stream.enqueue(new TextEncoder().encode("data: bad\n\ndata: good\n\n"));
    await flushPromises();
    expect([events, connections.length, cancelled]).toEqual([["good"], 1, []]);

    stream.close();
    await flushPromises();
    await scheduler.advance(1000);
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
      await flushPromises();
      expect(error).toHaveBeenCalledWith(new Error("not JSON"));
    } finally {
      error.mockRestore();
    }
  });

  test("a wait that the feed or retryMs gives above maxRetryMs is kept: maxRetryMs caps only the waits that grow", async () => {
    const { connections, open, scheduler } = setUp({ maxRetryMs: 300 });
    const stream = open();
    await flushPromises();
    stream.write("retry: 500\n\n");
    stream.end();
    await flushPromises();
    await scheduler.advance(499);
    expect(connections).toHaveLength(1);
    await scheduler.advance(1);
    expect(connections).toHaveLength(2);
    connections[1].reject(new TypeError("fetch failed"));
    await flushPromises();
    await scheduler.advance(499);
    expect(connections).toHaveLength(2);
    await scheduler.advance(1);
    expect(connections).toHaveLength(3);

    const slow = setUp({ retryMs: 400, maxRetryMs: 300 });
    slow.connections[0].reject(new TypeError("fetch failed"));
    await flushPromises();
    await slow.scheduler.advance(399);
    expect(slow.connections).toHaveLength(1);
    await slow.scheduler.advance(1);
    expect(slow.connections).toHaveLength(2);
  });

  test("each wait of the time of the computer lets go of the signal of the feed once it ends: the feed holds no listener of its waits", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const connections: Connection[] = [];
      followFeed((url, init = {}) => new Promise((resolve, reject) => { connections.push({ url, init, resolve, reject }); }), "/news", { onEvent: () => {} });
      for (let wait = 0; wait < 3; wait++) {
        connections.at(-1)!.resolve(new Response(null, { headers: { "content-type": "text/event-stream" } }));
        await flushPromises();
        await vi.advanceTimersByTimeAsync(1000);
      }

      expect(connections).toHaveLength(4);
      expect(getEventListeners(connections[3].init.signal!, "abort")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("close aborts the connection, and the feed tells nothing more: not the end of its connection, nor an event, and it does not connect again", async () => {
    const { connections, told, events, feed, open, scheduler } = setUp();
    const stream = open();
    await flushPromises();
    stream.write("data: a\n\n");
    await flushPromises();

    feed.close();
    expect(connections[0].init.signal?.aborted).toBe(true);
    stream.write("data: b\n\n");
    stream.end();
    await flushPromises();
    await scheduler.advance(60_000);

    expect([told, events, connections.length]).toEqual([["open"], [event("a")], 1]);
  });

  test("close while the feed waits stops the wait", async () => {
    const { connections, told, feed, open, scheduler } = setUp();
    open().end();
    await flushPromises();

    feed.close();

    expect(scheduler.pending).toBe(0);
    await scheduler.advance(60_000);
    expect([told, connections.length]).toEqual([["open", "end"], 1]);
  });

  test("close while the feed connects tells nothing of the abort", async () => {
    const { connections, told, feed, scheduler } = setUp();

    feed.close();
    connections[0].reject(new DOMException("aborted", "AbortError"));
    await flushPromises();
    await scheduler.advance(60_000);

    expect([told, connections.length]).toEqual([[], 1]);
  });

  test("close before a refusal comes tells nothing of it, and the feed does not connect again", async () => {
    const { connections, told, feed, scheduler } = setUp();

    feed.close();
    connections[0].resolve(Response.json({ detail: "busy" }, { status: 503 }));
    await flushPromises();
    await scheduler.advance(60_000);

    expect([told, connections.length]).toEqual([[], 1]);
  });

  test("close while the feed reads tells nothing of the abort", async () => {
    const { told, feed, open } = setUp();
    const stream = open();
    await flushPromises();

    feed.close();
    stream.fail(new DOMException("aborted", "AbortError"));
    await flushPromises();

    expect(told).toEqual(["open"]);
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
    await flushPromises();

    expect(events).toEqual(["a"]);
  });
});
