import { afterEach, describe, expect, test, vi } from "vitest";
import { WebSocketServer, type WebSocket as ServerSocket } from "ws";
import { FakeScheduler } from "../testing/shared/FakeScheduler.js";
import { openSocket } from "./socket.js";

/** A WebSocket server on a free port, with the sockets that it accepted and the messages that it received. */
async function server() {
  const wss = new WebSocketServer({ port: 0 });
  await new Promise(resolve => { wss.once("listening", resolve); });
  const sockets: ServerSocket[] = [];
  const received: string[] = [];
  const closes: string[] = [];
  wss.on("connection", socket => {
    sockets.push(socket);
    socket.on("message", data => { received.push((data as Buffer).toString()); });
    socket.on("close", (code, reason) => { closes.push(`${code} ${reason.toString()}`); });
  });
  return { url: `ws://127.0.0.1:${(wss.address() as { port: number }).port}/socket`, sockets, received, closes, close: () => new Promise(resolve => { wss.close(resolve); }) };
}

/** What a client told, as it came. */
function listener() {
  const told: string[] = [];
  return {
    told,
    options: {
      onOpen: () => { told.push("open"); },
      onMessage: (text: string) => { told.push(`message: ${text}`); },
      onClose: (code: number, reason: string) => { told.push(`close: ${code} ${reason}`); }
    }
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The WebSockets of the page, in place of those of the browser: the test opens them, writes in them, and closes them. */
function fakeSockets() {
  const sockets: FakeSocket[] = [];
  class FakeSocket extends EventTarget {
    static readonly OPEN = 1;
    readyState = 0;
    constructor(readonly url: string) {
      super();
      sockets.push(this);
    }
    open() {
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
    }
    write(data: unknown) {
      this.dispatchEvent(Object.assign(new Event("message"), { data }));
    }
    shut(code: number) {
      this.readyState = 3;
      this.dispatchEvent(Object.assign(new Event("close"), { code, reason: "" }));
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  const scheduler = new FakeScheduler();
  const opened = (...messages: unknown[]) => {
    sockets.at(-1)!.open();
    for (const message of messages) sockets.at(-1)!.write(message);
  };
  /** Closes the last socket with this code, then gives how long the client waits to open the next one: a minute at most. */
  const waitOf = async (code: number) => {
    const before = sockets.length;
    sockets.at(-1)!.shut(code);
    let waited = 0;
    while (sockets.length === before && waited < 60_000) {
      await scheduler.advance(10);
      waited += 10;
    }
    return waited;
  };
  return { sockets, opened, waitOf, scheduler };
}

const withWaits = (scheduler: FakeScheduler) => openSocket("ws://hub/socket", { onMessage: () => {}, retryMs: 100, maxRetryMs: 300, scheduler });

describe("openSocket", () => {
  test("gives each text message of the server", () => {
    const { opened } = fakeSockets();
    const { told, options } = listener();
    const socket = openSocket("ws://hub/socket", options);

    opened("hello");

    expect(told).toEqual(["open", "message: hello"]);
    socket.close();
  });

  test("leaves out a binary message", () => {
    const { opened } = fakeSockets();
    const { told, options } = listener();
    const socket = openSocket("ws://hub/socket", options);

    opened(new Blob([new Uint8Array([1, 2])]));

    expect(told).toEqual(["open"]);
    socket.close();
  });

  test("sends a text once the socket is open", async () => {
    const hub = await server();
    const { told, options } = listener();
    const socket = openSocket(hub.url, options);
    await expect.poll(() => told).toEqual(["open"]);

    expect(socket.send("hi")).toBe(true);

    await expect.poll(() => hub.received).toEqual(["hi"]);
    socket.close();
    await hub.close();
  });

  test("opens it again when the server closes it, as when the backend stops", async () => {
    const hub = await server();
    const { told, options } = listener();
    const scheduler = new FakeScheduler();
    const socket = openSocket(hub.url, { ...options, retryMs: 10, scheduler });
    await expect.poll(() => hub.sockets).toHaveLength(1);

    hub.sockets[0].close(1001, "The server stops");
    await expect.poll(() => told).toEqual(["open", "close: 1001 The server stops"]);
    await scheduler.advance(10);

    await expect.poll(() => hub.sockets).toHaveLength(2);
    await expect.poll(() => told).toEqual(["open", "close: 1001 The server stops", "open"]);
    socket.close();
    await hub.close();
  });

  test("close closes it for good, as a client that leaves", async () => {
    const hub = await server();
    const { told, options } = listener();
    const scheduler = new FakeScheduler();
    const socket = openSocket(hub.url, { ...options, scheduler });
    await expect.poll(() => told).toEqual(["open"]);

    socket.close();

    expect(socket.send("late")).toBe(false);
    await expect.poll(() => hub.closes).toEqual(["1000 The client leaves"]);
    expect(scheduler.pending).toBe(0);
    expect(hub.sockets).toHaveLength(1);
    await hub.close();
  });

  test("tells nothing of the close that the client asked, and opens no new socket", () => {
    const { sockets, opened, scheduler } = fakeSockets();
    const { told, options } = listener();
    const socket = openSocket("ws://hub/socket", { ...options, scheduler });
    opened();

    socket.close();
    sockets[0].shut(1000);

    expect(told).toEqual(["open"]);
    expect(scheduler.pending).toBe(0);
  });

  test("an address of the page is on its host, in ws: for http: and in wss: for https:", () => {
    const { sockets } = fakeSockets();
    vi.stubGlobal("location", { href: "http://hub.localhost:8090/models/qwen" });
    openSocket("/hub/socket", { onMessage: () => {} }).close();
    vi.stubGlobal("location", { href: "https://hub.example/" });
    openSocket("/hub/socket", { onMessage: () => {} }).close();
    openSocket("ws://other:1/x", { onMessage: () => {} }).close();

    expect(sockets.map(({ url }) => url)).toEqual(["ws://hub.localhost:8090/hub/socket", "wss://hub.example/hub/socket", "ws://other:1/x"]);
  });

  test("refuses to send before the socket is open", () => {
    fakeSockets();
    const socket = openSocket("ws://hub/socket", { onMessage: () => {} });

    expect(socket.send("too early")).toBe(false);
    socket.close();
  });

  test("a refused connection waits twice as long as the one before, up to the most", async () => {
    const { waitOf, scheduler } = fakeSockets();
    withWaits(scheduler);

    // A browser sees a refused upgrade as a close with 1006, before the socket opens.
    expect([await waitOf(1006), await waitOf(1006), await waitOf(1006), await waitOf(1006)]).toEqual([100, 200, 300, 300]);
  });

  test("a socket that closes before its first message fails", async () => {
    const { opened, waitOf, scheduler } = fakeSockets();
    withWaits(scheduler);
    await waitOf(1006);

    opened();

    expect(await waitOf(1001)).toBe(200);
  });

  test("a socket that got a message starts the waits again from the first one", async () => {
    const { opened, waitOf, scheduler } = fakeSockets();
    withWaits(scheduler);
    await waitOf(1006);
    await waitOf(1006);

    opened("the state");

    expect(await waitOf(1001)).toBe(100);
  });

  test("a binary message counts as a message", async () => {
    const { opened, waitOf, scheduler } = fakeSockets();
    withWaits(scheduler);
    await waitOf(1006);
    await waitOf(1006);

    opened(new Blob([]));

    expect(await waitOf(1006)).toBe(100);
  });

  test("a close for an internal error of the server fails, even after a message", async () => {
    const { opened, waitOf, scheduler } = fakeSockets();
    withWaits(scheduler);
    opened("the state");
    await waitOf(1011);

    opened("the state");

    expect(await waitOf(1011)).toBe(200);
  });

  test("close stops the retries", async () => {
    const { sockets, scheduler } = fakeSockets();
    const socket = withWaits(scheduler);

    socket.close();
    sockets.at(-1)!.shut(1000);
    await scheduler.advance(60_000);

    expect(sockets).toHaveLength(1);
  });

  test("a retryMs above maxRetryMs is kept: maxRetryMs caps only the waits that grow", async () => {
    const { waitOf, scheduler } = fakeSockets();
    openSocket("ws://hub/socket", { onMessage: () => {}, retryMs: 400, maxRetryMs: 300, scheduler });

    expect([await waitOf(1006), await waitOf(1006)]).toEqual([400, 400]);
  });

  test("close in onClose stops the socket for good: it does not open again, and tells nothing more", async () => {
    const { sockets, scheduler } = fakeSockets();
    const told: string[] = [];
    const socket = openSocket("ws://hub/socket", {
      scheduler,
      onOpen: () => { told.push("open"); },
      onMessage: text => { told.push(text); },
      onClose: code => {
        told.push(`close: ${code}`);
        socket.close();
      }
    });
    sockets[0].open();
    sockets[0].shut(1008);
    await scheduler.advance(60_000);

    expect([told, sockets.length, scheduler.pending]).toEqual([["open", "close: 1008"], 1, 0]);
  });

  test("close while the socket waits to open again stops the wait", async () => {
    const { sockets, scheduler } = fakeSockets();
    const socket = openSocket("ws://hub/socket", { onMessage: () => {}, scheduler });
    sockets[0].shut(1006);

    socket.close();

    expect(scheduler.pending).toBe(0);
    await scheduler.advance(60_000);
    expect(sockets).toHaveLength(1);
  });
});
