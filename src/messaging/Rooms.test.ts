import { describe, expect, test, vi } from "vitest";
import { answered, Request } from "./Request.js";
import { Rooms } from "./Rooms.js";
import { ROOMS_ENDED, sseComment, sseEvent } from "./sse.js";
import type { Socket } from "./upgrades.js";
import { FakeScheduler } from "../testing/shared/FakeScheduler.js";
import { flushPromises } from "../testing/shared/time.js";

/** The rooms of a test, with the errors that they report, and the time of the silences of their streams, which the test moves. */
function setUp() {
  const reported: unknown[] = [];
  const time = new FakeScheduler();
  return { reported, time, rooms: new Rooms(error => { reported.push(error); }, time) };
}

/** The request of a client, which leaves when the signal aborts. */
const ask = (signal?: AbortSignal) => new Request(new globalThis.Request("http://localhost/feed", { signal }));

/** The text of a message in a stream, and in a socket. */
const chunk = (data: unknown, event?: string) => sseEvent(JSON.stringify(data), { event });

/** The last text of a stream whose last room ended. */
const roomsEnded = sseComment(ROOMS_ENDED);
const message = (event: string, data: unknown) => JSON.stringify({ event, data });

/** The comment that keeps a silent stream alive. */
const KEEP_ALIVE = ": keep-alive\n\n";

/** The client of a stream: the chunks that it read so far, whether the stream ended, and its cancel. It waits for no chunk. */
function reading(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const client = { chunks: [] as string[], ended: false, cancel: () => reader.cancel() };
  void (async () => {
    for (let read = await reader.read(); !read.done; read = await reader.read()) client.chunks.push(decoder.decode(read.value));
    client.ended = true;
  })();
  return client;
}

/** The client of a socket: the messages that it received, and each close that the server asked for. */
function listening() {
  const received: string[] = [];
  const closed: { code: number; reason: string }[] = [];
  const socket: Socket = { send: text => { received.push(text); }, close: (code, reason) => { closed.push({ code, reason }); } };
  return { received, closed, socket };
}

describe("Rooms", () => {
  describe("a stream of server-sent events", () => {
    test("opens a stream, and writes its first event: the stream stays open", async () => {
      const { rooms } = setUp();

      const response = rooms.stream(ask(), { event: "state", id: "7", data: { items: 2 } });
      const client = reading(response);
      await flushPromises();

      expect([response.status, response.headers.get("content-type"), response.headers.get("cache-control")]).toEqual([200, "text/event-stream; charset=utf-8", "no-cache, no-transform"]);
      expect([client.chunks, client.ended]).toEqual([['event: state\nid: 7\ndata: {"items":2}\n\n'], false]);
    });

    test("writes its first event, then the messages that its rooms received since it joined them, then each next message, in the order of their emit", async () => {
      const { rooms, reported } = setUp();
      const request = ask();
      rooms.to("news").emit("added", "before the join");
      rooms.join(request, "news");
      rooms.to("news").emit("added", 1);
      rooms.join(request, "alerts");
      rooms.to("alerts").emit("raised", 2);
      rooms.to("news").emit("added", 3);

      const client = reading(rooms.stream(request, { data: "state" }));
      rooms.to("alerts").emit("raised", 4);
      rooms.to("news").emit("added", 5);
      await flushPromises();

      expect(client.chunks).toEqual([chunk("state"), chunk(1, "added"), chunk(2, "raised"), chunk(3, "added"), chunk(4, "raised"), chunk(5, "added")]);
      expect(client.chunks[1]).toBe("event: added\ndata: 1\n\n");
      expect(reported).toEqual([]);
    });

    test("joins rooms once it is open too", async () => {
      const { rooms } = setUp();
      const request = ask();
      const client = reading(rooms.stream(request, { data: "state" }));

      rooms.join(request, "news");
      rooms.to("news").emit("added", 1);
      await flushPromises();

      expect(client.chunks).toEqual([chunk("state"), chunk(1, "added")]);
    });

    test("a first event whose data JSON cannot write is refused, and nothing waits", () => {
      const { rooms, time } = setUp();

      expect(() => rooms.stream(ask(), { data: undefined })).toThrow(new TypeError("The data of a server-sent event is a value of JSON, not undefined"));
      expect(time.pending).toBe(0);
    });

    test("a stream that stays silent gets a comment every 15 s, which keeps its connection alive", async () => {
      const { rooms, time } = setUp();
      const client = reading(rooms.stream(ask(), { data: "state" }));

      await time.advance(14_999);
      expect(client.chunks).toEqual([chunk("state")]);
      await time.advance(1);
      expect(client.chunks).toEqual([chunk("state"), KEEP_ALIVE]);
      await time.advance(14_999);
      expect(client.chunks).toEqual([chunk("state"), KEEP_ALIVE]);
      await time.advance(1);
      expect(client.chunks).toEqual([chunk("state"), KEEP_ALIVE, KEEP_ALIVE]);
    });

    test("the silence counts from the last text written: a message of a room starts it again", async () => {
      const { rooms, time } = setUp();
      const request = ask();
      rooms.join(request, "news");
      const client = reading(rooms.stream(request, { data: "state" }));

      await time.advance(10_000);
      rooms.to("news").emit("added", 1);
      expect(time.pending).toBe(1);
      await time.advance(14_999);
      expect(client.chunks).toEqual([chunk("state"), chunk(1, "added")]);
      await time.advance(1);
      expect(client.chunks).toEqual([chunk("state"), chunk(1, "added"), KEEP_ALIVE]);
    });

    test("ends when its client leaves, as its request aborts: it leaves its rooms, and waits for no silence", async () => {
      const { rooms, time, reported } = setUp();
      const leaving = new AbortController();
      const request = ask(leaving.signal);
      rooms.join(request, "news");
      const client = reading(rooms.stream(request, { data: "state" }));

      leaving.abort();
      rooms.to("news").emit("added", 1);
      await flushPromises();

      expect([client.chunks, client.ended]).toEqual([[chunk("state")], true]);
      expect([time.pending, reported]).toEqual([0, []]);
    });

    test("ends when its client cancels its reading: it leaves its rooms, and waits for no silence", async () => {
      const { rooms, time, reported } = setUp();
      const request = ask();
      rooms.join(request, "news");
      const client = reading(rooms.stream(request, { data: "state" }));
      await flushPromises();

      await client.cancel();
      rooms.to("news").emit("added", 1);

      expect([client.chunks, client.ended]).toEqual([[chunk("state")], true]);
      expect([time.pending, reported]).toEqual([0, []]);
    });

    test("ends when the backend stops, after what it wrote: it leaves its rooms, and waits for no silence", async () => {
      const { rooms, time, reported } = setUp();
      const request = ask();
      rooms.join(request, "news");
      const response = rooms.stream(request, { data: "state" });
      rooms.to("news").emit("added", 1);

      rooms.end();
      rooms.to("news").emit("added", 2);

      expect(await response.text()).toBe(`${chunk("state")}${chunk(1, "added")}`);
      expect([time.pending, reported]).toEqual([0, []]);
    });

    test("a stream that opens once the backend stopped writes its first event and what its rooms received, then ends", async () => {
      const { rooms, time } = setUp();
      const request = ask();
      rooms.join(request, "news");
      rooms.to("news").emit("added", 1);
      rooms.end();
      rooms.to("news").emit("added", 2);

      const response = rooms.stream(request, { data: "state" });
      rooms.to("news").emit("added", 3);

      expect(await response.text()).toBe(`${chunk("state")}${chunk(1, "added")}${chunk(2, "added")}`);
      expect(time.pending).toBe(0);
    });

    test("a stream that opens for a client that left already writes its first event and what its rooms received, then ends", async () => {
      const { rooms, time } = setUp();
      const request = ask(AbortSignal.abort());
      rooms.join(request, "news");
      rooms.to("news").emit("added", 1);

      const response = rooms.stream(request, { data: "state" });
      rooms.to("news").emit("added", 2);

      expect(await response.text()).toBe(`${chunk("state")}${chunk(1, "added")}`);
      expect(time.pending).toBe(0);
    });

    test("a stream that ended ends once only: its request that aborts after, and the backend that stops, do nothing more", async () => {
      const { rooms, reported } = setUp();
      const leaving = new AbortController();
      const cancelled = reading(rooms.stream(ask(leaving.signal), { data: "state" }));
      const stopped = rooms.stream(ask(leaving.signal), { data: "state" });
      await cancelled.cancel();

      rooms.end();
      rooms.end();
      leaving.abort();
      await flushPromises();

      expect(await stopped.text()).toBe(chunk("state"));
      expect(reported).toEqual([]);
    });
  });

  describe("a socket", () => {
    test("gets the messages of its rooms in JSON, { event, data }: those that its rooms received since it joined them, then each next message", () => {
      const { rooms, reported } = setUp();
      const request = ask();
      const client = listening();
      rooms.to("news").emit("added", "before the join");
      rooms.join(request, "news");
      rooms.to("news").emit("added", { item: 1 });
      rooms.join(request, "alerts");
      rooms.to("alerts").emit("raised", 2);

      rooms.open(request, client.socket);
      rooms.to("news").emit("added", 3);
      rooms.to("alerts").emit("raised", 4);

      expect(client.received).toEqual(['{"event":"added","data":{"item":1}}', message("raised", 2), message("added", 3), message("raised", 4)]);
      expect([client.closed, reported]).toEqual([[], []]);
    });

    test("closes when the backend stops, and at once when it opens after: it got what its rooms received before", () => {
      const { rooms } = setUp();
      const [open, late] = [listening(), listening()];
      const [request, lateRequest] = [ask(), ask()];
      rooms.open(request, open.socket);
      rooms.join(lateRequest, "news");
      rooms.to("news").emit("added", 1);

      rooms.end();
      rooms.open(lateRequest, late.socket);

      expect(open.closed).toEqual([{ code: 1001, reason: "The server stops" }]);
      expect([late.received, late.closed]).toEqual([[message("added", 1)], [{ code: 1001, reason: "The server stops" }]]);
    });

    test("closes when its client leaves, as its request aborts, and at once when it opens after", () => {
      const { rooms } = setUp();
      const leaving = new AbortController();
      const [open, late] = [listening(), listening()];
      rooms.open(ask(leaving.signal), open.socket);

      leaving.abort();
      rooms.open(ask(leaving.signal), late.socket);

      expect([open.closed, late.closed]).toEqual([[{ code: 1001, reason: "The server stops" }], [{ code: 1001, reason: "The server stops" }]]);
    });

    test("a socket that closed leaves its rooms: it gets no more of their messages, and its request that aborts after closes nothing", () => {
      const { rooms } = setUp();
      const leaving = new AbortController();
      const request = ask(leaving.signal);
      const client = listening();
      rooms.join(request, "news");
      rooms.open(request, client.socket);
      rooms.to("news").emit("added", 1);

      rooms.close(request);
      rooms.to("news").emit("added", 2);
      leaving.abort();
      rooms.end();

      expect([client.received, client.closed]).toEqual([[message("added", 1)], []]);
    });

    test("a connection that ended joins no room: nothing is kept for it", () => {
      const { rooms } = setUp();
      const request = ask();
      const client = listening();
      rooms.open(request, client.socket);
      rooms.close(request);

      rooms.join(request, "news");
      rooms.to("news").emit("added", 1);
      rooms.open(request, client.socket);
      rooms.to("news").emit("added", 2);

      expect(client.received).toEqual([]);
    });
  });

  describe("a message to a room", () => {
    test("goes to each connection of the room, a stream or a socket, and to no connection of another room", async () => {
      const { rooms } = setUp();
      const [reader, both, other] = [ask(), ask(), ask()];
      const [bothClient, otherClient] = [listening(), listening()];
      rooms.join(reader, "news");
      rooms.join(both, "news");
      rooms.join(both, "alerts");
      rooms.join(other, "alerts");
      const client = reading(rooms.stream(reader, { data: "state" }));
      rooms.open(both, bothClient.socket);
      rooms.open(other, otherClient.socket);

      rooms.to("news").emit("added", 1);
      rooms.to("alerts").emit("raised", 2);
      rooms.to("empty").emit("lost", 3);
      await flushPromises();

      expect(client.chunks).toEqual([chunk("state"), chunk(1, "added")]);
      expect([bothClient.received, otherClient.received]).toEqual([[message("added", 1), message("raised", 2)], [message("raised", 2)]]);
    });

    test("a connection that left a room gets no more of its messages: it keeps those that it got before, and those of its other rooms", () => {
      const { rooms } = setUp();
      const request = ask();
      const client = listening();
      rooms.join(request, "news");
      rooms.join(request, "alerts");
      rooms.to("news").emit("added", 1);

      rooms.leave(request, "news");
      rooms.to("news").emit("added", 2);
      rooms.open(request, client.socket);
      rooms.to("news").emit("added", 3);
      rooms.to("alerts").emit("raised", 4);
      rooms.leave(request, "alerts");
      rooms.to("alerts").emit("raised", 5);

      expect(client.received).toEqual([message("added", 1), message("raised", 4)]);
    });

    test("a request that joined no room leaves a room all the same: nothing happens", () => {
      const { rooms } = setUp();

      expect(() => { rooms.leave(ask(), "news"); }).not.toThrow();
    });

    test("is written in JSON once for all the streams of its room, and once for all its sockets", async () => {
      const { rooms } = setUp();
      const requests = [ask(), ask(), ask(), ask()];
      for (const request of requests) rooms.join(request, "news");
      const streams = [reading(rooms.stream(requests[0], { data: "state" })), reading(rooms.stream(requests[1], { data: "state" }))];
      const sockets = [listening(), listening()];
      rooms.open(requests[2], sockets[0].socket);
      rooms.open(requests[3], sockets[1].socket);
      let written = 0;

      rooms.to("news").emit("counted", { toJSON: () => ++written });
      await flushPromises();

      expect(streams.map(client => client.chunks)).toEqual([[chunk("state"), chunk(1, "counted")], [chunk("state"), chunk(1, "counted")]]);
      expect(sockets.map(client => client.received)).toEqual([[message("counted", 2)], [message("counted", 2)]]);
      expect(written).toBe(2);
    });

    test("a message that a stream cannot write, as data that is no value of JSON, or a name on two lines, is the error of who emits it: no connection gets it", () => {
      const { rooms, reported } = setUp();
      const request = ask();
      const client = listening();
      rooms.join(request, "news");
      rooms.open(request, client.socket);

      expect(() => { rooms.to("news").emit("added", undefined); }).toThrow(new TypeError("The data of a server-sent event is a value of JSON, not undefined"));
      expect(() => { rooms.to("news").emit("added", () => 1); }).toThrow(new TypeError("The data of a server-sent event is a value of JSON, not function"));
      expect(() => { rooms.to("news").emit("added", 1n); }).toThrow(TypeError);
      expect(() => { rooms.to("news").emit("added\nretry: 1", 1); }).toThrow(new Error('The event of a server-sent event holds no line break: "added\\nretry: 1"'));
      expect([client.received, reported]).toEqual([[], []]);
    });

    test("a write that fails on one connection is reported: the other connections get the message", () => {
      const { rooms, reported } = setUp();
      const [first, broken, last] = [ask(), ask(), ask()];
      const [before, after] = [listening(), listening()];
      for (const request of [first, broken, last]) rooms.join(request, "news");
      rooms.to("news").emit("added", 1);
      rooms.open(first, before.socket);
      rooms.open(broken, { send: text => { throw new Error(`cannot send ${text}`); }, close: () => {} });
      rooms.open(last, after.socket);

      rooms.to("news").emit("added", 2);

      expect([before.received, after.received]).toEqual([[message("added", 1), message("added", 2)], [message("added", 1), message("added", 2)]]);
      expect(reported).toEqual([new Error(`cannot send ${message("added", 1)}`), new Error(`cannot send ${message("added", 2)}`)]);
    });
  });

  describe("the last message of a room", () => {
    test("goes to each connection of the room, then each stream of the room ends with the comment that its rooms ended: it leaves its rooms, and waits for no silence", async () => {
      const { rooms, time, reported } = setUp();
      const [first, second, other] = [ask(), ask(), ask()];
      for (const request of [first, second]) rooms.join(request, "answer:1");
      rooms.join(other, "answer:2");
      const clients = [first, second, other].map(request => reading(rooms.stream(request, { data: "queued" })));
      rooms.to("answer:1").emit("text", "Hel");

      rooms.to("answer:1").end("end", { tokens: 2 });
      rooms.to("answer:1").emit("text", "lo");
      await flushPromises();

      expect(clients.map(client => [client.chunks, client.ended])).toEqual([
        [[chunk("queued"), chunk("Hel", "text"), chunk({ tokens: 2 }, "end"), roomsEnded], true],
        [[chunk("queued"), chunk("Hel", "text"), chunk({ tokens: 2 }, "end"), roomsEnded], true],
        [[chunk("queued")], false]
      ]);
      expect([time.pending, reported]).toEqual([1, []]);
    });

    test("a stream that follows another room leaves only the room that ended, and stays open: it ends with the last of its rooms", async () => {
      const { rooms } = setUp();
      const request = ask();
      rooms.join(request, "answer:1");
      rooms.join(request, "answer:2");
      const client = reading(rooms.stream(request, { data: "queued" }));

      rooms.to("answer:1").end("end", 1);
      rooms.to("answer:1").emit("text", "lost");
      rooms.to("answer:2").emit("text", "kept");
      await flushPromises();
      const before = [client.chunks.slice(), client.ended];
      rooms.leave(request, "answer:2");
      rooms.to("answer:2").end("end", 2);
      await flushPromises();

      expect(before).toEqual([[chunk("queued"), chunk(1, "end"), chunk("kept", "text")], false]);
      expect([client.chunks, client.ended]).toEqual([[chunk("queued"), chunk(1, "end"), chunk("kept", "text")], false]);
    });

    test("a socket gets the last message, and leaves the room: it stays open, and gets the messages of its other rooms", () => {
      const { rooms } = setUp();
      const [both, only] = [ask(), ask()];
      const [bothClient, onlyClient] = [listening(), listening()];
      rooms.join(both, "answer:1");
      rooms.join(both, "news");
      rooms.join(only, "answer:1");
      rooms.open(both, bothClient.socket);
      rooms.open(only, onlyClient.socket);

      rooms.to("answer:1").end("end", 1);
      rooms.to("answer:1").emit("text", "lost");
      rooms.to("news").emit("added", 2);

      expect([bothClient.received, onlyClient.received]).toEqual([[message("end", 1), message("added", 2)], [message("end", 1)]]);
      expect([bothClient.closed, onlyClient.closed]).toEqual([[], []]);
    });

    test("a stream that is not open yet keeps the last message, and ends once it opens, after its first event and what its rooms received before", async () => {
      const { rooms, time } = setUp();
      const request = ask();
      rooms.join(request, "answer:1");
      rooms.to("answer:1").emit("text", "Hel");
      rooms.to("answer:1").end("end", 2);
      rooms.to("answer:1").emit("text", "lost");

      const client = reading(rooms.stream(request, { data: "queued" }));
      await flushPromises();

      expect([client.chunks, client.ended]).toEqual([[chunk("queued"), chunk("Hel", "text"), chunk(2, "end"), roomsEnded], true]);
      expect(time.pending).toBe(0);
    });

    test("a connection that joins a room after one of its rooms ended, before it opens, follows it: its stream stays open", async () => {
      const { rooms } = setUp();
      const request = ask();
      rooms.join(request, "answer:1");
      rooms.to("answer:1").end("end", 1);
      rooms.join(request, "answer:2");

      const client = reading(rooms.stream(request, { data: "queued" }));
      rooms.to("answer:2").emit("text", "kept");
      await flushPromises();

      expect([client.chunks, client.ended]).toEqual([[chunk("queued"), chunk(1, "end"), chunk("kept", "text")], false]);
    });

    test("a socket that is not open yet gets the last message once it opens, and stays open", () => {
      const { rooms } = setUp();
      const request = ask();
      const client = listening();
      rooms.join(request, "answer:1");
      rooms.to("answer:1").end("end", 1);

      rooms.open(request, client.socket);

      expect([client.received, client.closed]).toEqual([[message("end", 1)], []]);
    });

    test("a last message that a stream cannot write is the error of who ends the room: no connection gets it, and the room goes on", async () => {
      const { rooms, reported } = setUp();
      const request = ask();
      rooms.join(request, "answer:1");
      const client = reading(rooms.stream(request, { data: "queued" }));

      expect(() => { rooms.to("answer:1").end("end", undefined); }).toThrow(new TypeError("The data of a server-sent event is a value of JSON, not undefined"));
      rooms.to("answer:1").emit("text", "kept");
      await flushPromises();

      expect([client.chunks, client.ended, reported]).toEqual([[chunk("queued"), chunk("kept", "text")], false, []]);
    });

    test("a write of the last message that fails on one connection is reported: it leaves the room all the same, and the other connections get the message", () => {
      const { rooms, reported } = setUp();
      const [broken, last] = [ask(), ask()];
      const after = listening();
      rooms.join(broken, "answer:1");
      rooms.join(last, "answer:1");
      rooms.open(broken, { send: text => { throw new Error(`cannot send ${text}`); }, close: () => {} });
      rooms.open(last, after.socket);

      rooms.to("answer:1").end("end", 1);
      rooms.to("answer:1").emit("text", "lost");

      expect([after.received, reported]).toEqual([[message("end", 1)], [new Error(`cannot send ${message("end", 1)}`)]]);
    });

    test("a room that no connection follows ends all the same: nothing happens", () => {
      const { rooms, reported } = setUp();

      expect(() => { rooms.to("answer:1").end("end", 1); }).not.toThrow();
      expect(reported).toEqual([]);
    });

    test("a stream that the last message ended ends once only: its request that aborts after, and the backend that stops, do nothing more", async () => {
      const { rooms, reported } = setUp();
      const leaving = new AbortController();
      const request = ask(leaving.signal);
      rooms.join(request, "answer:1");
      const response = rooms.stream(request, { data: "queued" });

      rooms.to("answer:1").end("end", 1);
      leaving.abort();
      rooms.end();

      expect(await response.text()).toBe(`${chunk("queued")}${chunk(1, "end")}${roomsEnded}`);
      expect(reported).toEqual([]);
    });
  });

  describe("a connection that joined a room, once its controller answered", () => {
    test("is dropped when it opened no stream and no socket: nothing is kept for it", () => {
      const { rooms } = setUp();
      const request = ask();
      const client = listening();
      rooms.join(request, "news");
      rooms.to("news").emit("added", 1);

      answered(request);
      rooms.to("news").emit("added", 2);
      rooms.open(request, client.socket);
      rooms.to("news").emit("added", 3);

      expect(client.received).toEqual([]);
    });

    test("stays in its rooms when it opened a stream, or a socket", async () => {
      const { rooms } = setUp();
      const [streamed, upgraded] = [ask(), ask()];
      const socketClient = listening();
      rooms.join(streamed, "news");
      rooms.join(upgraded, "news");
      const streamClient = reading(rooms.stream(streamed, { data: "state" }));
      rooms.open(upgraded, socketClient.socket);

      answered(streamed);
      answered(upgraded);
      rooms.to("news").emit("added", 1);
      await flushPromises();

      expect(streamClient.chunks).toEqual([chunk("state"), chunk(1, "added")]);
      expect(socketClient.received).toEqual([message("added", 1)]);
    });
  });

  describe("unless it is told otherwise", () => {
    test("reports to the console", () => {
      const written: unknown[] = [];
      const spy = vi.spyOn(console, "error").mockImplementation((error: unknown) => { written.push(error); });
      try {
        const rooms = new Rooms();
        const request = ask();
        rooms.join(request, "news");
        rooms.open(request, { send: () => { throw new Error("cannot send"); }, close: () => {} });
        rooms.to("news").emit("added", 1);
      } finally { spy.mockRestore(); }
      expect(written).toEqual([new Error("cannot send")]);
    });

    test("counts the silences of its streams with the time of the computer", async () => {
      try {
        vi.useFakeTimers();
        const client = reading(new Rooms(() => {}).stream(ask(), { data: "state" }));

        await vi.advanceTimersByTimeAsync(15_000);

        expect(client.chunks).toEqual([chunk("state"), KEEP_ALIVE]);
        await client.cancel();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
