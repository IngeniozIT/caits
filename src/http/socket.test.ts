import { afterEach, describe, expect, test, vi } from "vitest";
import { WebSocketServer, type WebSocket as ServerSocket } from "ws";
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("openSocket", () => {
  test("opens a WebSocket, gives each text message of the server, leaves out a binary one, and sends text once it is open", async () => {
    const hub = await server();
    const { told, options } = listener();
    const socket = openSocket(hub.url, options);
    expect(socket.send("too early")).toBe(false);
    await expect.poll(() => hub.sockets).toHaveLength(1);
    await expect.poll(() => told).toEqual(["open"]);

    hub.sockets[0].send(Buffer.from([1, 2]));
    hub.sockets[0].send("hello");
    expect(socket.send("hi")).toBe(true);

    await expect.poll(() => told).toEqual(["open", "message: hello"]);
    await expect.poll(() => hub.received).toEqual(["hi"]);
    socket.close();
    await hub.close();
  });

  test("opens it again when the server closes it, as when the backend stops; close closes it for good, with 1000", async () => {
    const hub = await server();
    const { told, options } = listener();
    const socket = openSocket(hub.url, { ...options, retryMs: 10 });
    await expect.poll(() => hub.sockets).toHaveLength(1);

    hub.sockets[0].close(1001, "The server stops");
    await expect.poll(() => hub.sockets).toHaveLength(2);
    await expect.poll(() => told).toEqual(["open", "close: 1001 The server stops", "open"]);

    socket.close();
    expect(socket.send("late")).toBe(false);
    // A client gives back the code of a close that the server asked, without its reason; it gives its own reason.
    await expect.poll(() => hub.closes).toEqual(["1001 ", "1000 The client leaves"]);
    await new Promise(resolve => { setTimeout(resolve, 50); });
    expect(hub.sockets).toHaveLength(2);
    expect(told).toEqual(["open", "close: 1001 The server stops", "open"]);
    await hub.close();
  });

  test("an address of the page is on its host, in ws: for http: and in wss: for https:", () => {
    const opened: string[] = [];
    vi.stubGlobal("WebSocket", class extends EventTarget {
      static readonly OPEN = 1;
      readonly readyState = 0;
      constructor(url: string) {
        super();
        opened.push(url);
      }
      close() {}
    });
    vi.stubGlobal("location", { href: "http://hub.localhost:8090/models/qwen" });
    openSocket("/hub/socket", { onMessage: () => {} }).close();
    vi.stubGlobal("location", { href: "https://hub.example/" });
    openSocket("/hub/socket", { onMessage: () => {} }).close();
    openSocket("ws://other:1/x", { onMessage: () => {} }).close();

    expect(opened).toEqual(["ws://hub.localhost:8090/hub/socket", "wss://hub.example/hub/socket", "ws://other:1/x"]);
  });

  test("a connection that fails before it opens waits twice as long as the one before, up to the most; one that opens starts again from the first wait", () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    class FakeSocket extends EventTarget {
      static readonly OPEN = 1;
      readyState = 0;
      constructor() {
        super();
        sockets.push(this);
      }
      open() {
        this.readyState = 1;
        this.dispatchEvent(new Event("open"));
      }
      shut(code: number) {
        this.readyState = 3;
        this.dispatchEvent(Object.assign(new Event("close"), { code, reason: "" }));
      }
      close() {}
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    const socket = openSocket("ws://hub/socket", { onMessage: () => {}, retryMs: 100, maxRetryMs: 300 });
    const waitOf = () => {
      const before = sockets.length;
      sockets.at(-1)!.shut(1006);
      let waited = 0;
      while (sockets.length === before) {
        vi.advanceTimersByTime(10);
        waited += 10;
      }
      return waited;
    };

    expect([waitOf(), waitOf(), waitOf(), waitOf()]).toEqual([100, 200, 300, 300]);
    sockets.at(-1)!.open();
    // A socket that opened, then closed, waits the first wait; the one that fails after it too.
    expect([waitOf(), waitOf(), waitOf()]).toEqual([100, 100, 200]);
    socket.close();
    sockets.at(-1)!.shut(1000);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(8);
  });

  test("close while the socket waits to open again stops the wait", () => {
    vi.useFakeTimers();
    const sockets: EventTarget[] = [];
    vi.stubGlobal("WebSocket", class extends EventTarget {
      static readonly OPEN = 1;
      readonly readyState = 3;
      constructor() {
        super();
        sockets.push(this);
      }
      close() {}
    });
    const socket = openSocket("ws://hub/socket", { onMessage: () => {} });
    // The socket closes: the client waits 1 s to open it again.
    sockets[0].dispatchEvent(Object.assign(new Event("close"), { code: 1006, reason: "" }));

    socket.close();
    vi.advanceTimersByTime(60_000);

    expect(sockets).toHaveLength(1);
  });
});
