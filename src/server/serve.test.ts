import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { EventEmitter } from "node:events";
import { connect, type Socket as NetSocket } from "node:net";
import { Agent, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { afterEach, describe, expect, test, vi } from "vitest";
import { WebSocket as WsClient } from "ws";
import { upgradeOf, type Connection, type Socket } from "../messaging/upgrades.js";
import { flushPromises } from "../testing/shared/time.js";
import { answerTheEndToEndTests, serve, stopOnSignalsAndErrors } from "./serve.js";

/**
 * What the backend of a test did, in order: each boot and each stop, and when the requests that its stop waited for were done; the
 * variables of each boot; and the end of the grace that each stop got, with whether it had come when the stop started.
 */
function testBackend() {
  const done: string[] = [];
  const variables: Readonly<Record<string, string>>[] = [];
  const graces: { signal: AbortSignal; overAtStart: boolean }[] = [];
  let boots = 0;
  const boot = async (given: Readonly<Record<string, string>>) => {
    const number = ++boots;
    done.push(`boot ${number}`);
    variables.push(given);
    return async (requestsDone: Promise<unknown>, graceOver: AbortSignal) => {
      done.push(`stop ${number}`);
      graces.push({ signal: graceOver, overAtStart: graceOver.aborted });
      await requestsDone;
      done.push(`stopped ${number}`);
    };
  };
  return { done, variables, graces, boot };
}

const answer = (text: string) => (_request: IncomingMessage, response: ServerResponse) => { response.end(text); };
const url = (port: number) => `http://127.0.0.1:${port}/`;

describe("serve", () => {
  test("boots the backend, then serves the requests on its port", async () => {
    const backend = testBackend();
    const served = await serve({ handle: answer("hello"), port: 0, boot: backend.boot });

    expect(backend.done).toEqual(["boot 1"]);
    expect(await (await fetch(url(served.port))).text()).toBe("hello");
    await served.close();
  });

  test("listens on every IPv4 address, and on no IPv6 one: under WSL, Docker Desktop reaches only such a server", async () => {
    const served = await serve({ handle: answer("hello"), port: 0, boot: testBackend().boot });
    const reached = (host: string) => new Promise<boolean>(resolve => {
      const socket = connect({ host, port: served.port }, () => {
        socket.end();
        resolve(true);
      }).once("error", () => { resolve(false); });
    });

    expect([await reached("127.0.0.1"), await reached("::1")]).toEqual([true, false]);
    await served.close();
  });

  test("reboot stops the backend, then boots it again: never two backends at once, even when two reboots come together", async () => {
    const backend = testBackend();
    const served = await serve({ handle: answer("hello"), port: 0, boot: backend.boot });

    await Promise.all([served.reboot(), served.reboot()]);

    expect(backend.done).toEqual(["boot 1", "stop 1", "stopped 1", "boot 2", "stop 2", "stopped 2", "boot 3"]);
    // A reboot lets no request end: the stop gets no grace.
    expect(backend.graces.map(grace => grace.overAtStart)).toEqual([true, true]);
    await served.close();
  });

  test("close serves no new request, and stops the backend once the requests that run end", async () => {
    const backend = testBackend();
    let respond: (() => void) | undefined;
    const served = await serve({
      handle: (_request, response) => { respond = () => { response.end("late"); }; },
      port: 0,
      boot: backend.boot
    });
    const running = fetch(url(served.port)).then(response => response.text());
    await expect.poll(() => respond).toBeDefined();

    const closing = served.close();
    await flushPromises();
    expect(backend.done).toEqual(["boot 1", "stop 1"]);
    await expect(fetch(url(served.port))).rejects.toThrow();

    respond?.();
    expect(await running).toBe("late");
    await closing;
    expect(backend.done).toEqual(["boot 1", "stop 1", "stopped 1"]);
  });

  test("a handler that throws is reported: its request gets a 500, or its connection closes once the response started", async () => {
    const reported: unknown[] = [];
    const served = await serve({
      handle: (request, response) => {
        if (request.url === "/started") response.writeHead(200).write("the start");
        throw new Error(`broken ${request.url}`);
      },
      port: 0,
      boot: testBackend().boot,
      reportError: error => { reported.push(error); }
    });

    expect((await fetch(`${url(served.port)}before`)).status).toBe(500);
    await expect(fetch(`${url(served.port)}started`).then(response => response.text())).rejects.toThrow();

    expect(reported).toEqual([new Error("broken /before"), new Error("broken /started")]);
    await served.close();
  });

  test("while the server runs, a connection stays open between two requests", async () => {
    const ports: (number | undefined)[] = [];
    const served = await serve({ handle: (request, response) => { ports.push(request.socket.remotePort); response.end("hello"); }, port: 0, boot: testBackend().boot });
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const get = () => new Promise<void>((resolve, reject) => {
      httpRequest({ port: served.port, agent }, response => { response.resume().on("end", resolve); }).on("error", reject).end();
    });

    await get();
    await get();

    expect(ports).toHaveLength(2);
    expect(ports[1]).toBe(ports[0]);
    agent.destroy();
    await served.close();
  });

  test("a stream that ends while the server closes closes its connection: the close does not wait for the client to let it go", async () => {
    let respond: (() => void) | undefined;
    const served = await serve({
      handle: (_request, response) => {
        // The stream starts before the server closes: its headers say that the connection stays open.
        response.writeHead(200).write("the start, ");
        respond = () => { response.end("the end"); };
      },
      port: 0,
      boot: testBackend().boot
    });
    // An agent that keeps its connections open, as long as the server keeps them: 5 s after the last response, for Node.
    const agent = new Agent({ keepAlive: true });
    const answered = new Promise<string>((resolve, reject) => {
      httpRequest({ port: served.port, agent }, response => {
        let text = "";
        response.on("data", chunk => { text += chunk; }).on("end", () => { resolve(text); });
      }).on("error", reject).end();
    });
    await expect.poll(() => respond).toBeDefined();

    const closing = served.close();
    await flushPromises();
    respond?.();

    expect(await answered).toBe("the start, the end");
    expect(await Promise.race([closing.then(() => "closed"), new Promise(resolve => { setTimeout(resolve, 2000, "still open"); })])).toBe("closed");
    agent.destroy();
  });

  test("a request that comes while the server closes, on a connection that still serves another, gets a 503 that closes the connection", async () => {
    const handled: string[] = [];
    let respond: () => void = () => {};
    const served = await serve({
      handle: (request, response) => {
        handled.push(String(request.url));
        if (request.url === "/first") respond = () => { response.end("first"); };
        else response.end("second");
      },
      port: 0,
      boot: testBackend().boot
    });
    const socket = connect(served.port, "127.0.0.1");
    let received = "";
    socket.on("data", chunk => { received += String(chunk); });
    const ended = new Promise(resolve => { socket.on("close", resolve); });
    socket.write("GET /first HTTP/1.1\r\nHost: localhost\r\n\r\n");
    await expect.poll(() => handled).toEqual(["/first"]);

    const closing = served.close();
    await flushPromises();
    // The client sends its next request without waiting for the response to the first, on the same connection.
    const secondRead = requestStarts("/second");
    socket.write("GET /second HTTP/1.1\r\nHost: localhost\r\n\r\n");
    await secondRead;
    respond();
    await ended;

    const [, second = ""] = received.split(/(?=HTTP\/1\.1 )/);
    expect(received).toMatch(/^HTTP\/1\.1 200 OK\r\n[^]*\r\n\r\nfirstHTTP/);
    expect(second).toMatch(/^HTTP\/1\.1 503 Service Unavailable\r\n/);
    expect(second).toMatch(/\r\nConnection: close\r\n/i);
    expect(handled).toEqual(["/first"]);
    await closing;
  });

  test("a request that comes during a reboot waits for the new backend", async () => {
    const done: string[] = [];
    let booted: () => void = () => {};
    let boots = 0;
    const served = await serve({
      handle: (_request, response) => { done.push("request"); response.end("hello"); },
      port: 0,
      boot: async () => {
        done.push(`boot ${++boots}`);
        if (boots === 2) await new Promise<void>(resolve => { booted = resolve; });
        return async () => { done.push("stop"); };
      }
    });
    const rebooting = served.reboot();
    await expect.poll(() => done).toEqual(["boot 1", "stop", "boot 2"]);

    const started = requestStarts("/");
    const answering = new Promise<string>((resolve, reject) => {
      httpRequest({ port: served.port }, response => {
        let text = "";
        response.on("data", chunk => { text += chunk; }).on("end", () => { resolve(text); });
      }).on("error", reject).end();
    });
    // The server has read the request: one that it would serve now, it would have served once its promises are done.
    await started;
    await flushPromises();
    expect(done).toEqual(["boot 1", "stop", "boot 2"]);
    booted();
    expect(await answering).toBe("hello");
    await rebooting;
    expect(done).toEqual(["boot 1", "stop", "boot 2", "request"]);
    await served.close();
  });

  test("a reboot whose boot fails reports the error, gives it, and serves on: the next reboot boots again, and gives nothing", async () => {
    const done: string[] = [];
    const reported: unknown[] = [];
    let boots = 0;
    const served = await serve({
      handle: answer("hello"),
      port: 0,
      boot: async () => {
        done.push(`boot ${++boots}`);
        if (boots === 2) throw new SyntaxError("a typo");
        return async () => { done.push(`stop ${boots}`); };
      },
      reportError: error => { reported.push(error); }
    });

    expect(await served.reboot()).toEqual(new SyntaxError("a typo"));
    expect(reported).toEqual([new SyntaxError("a typo")]);
    expect(await (await fetch(url(served.port))).text()).toBe("hello");
    expect(await served.reboot()).toBeUndefined();
    await served.close();

    expect(done).toEqual(["boot 1", "stop 1", "boot 2", "boot 3", "stop 3"]);
  });

  test("by default, a boot that fails at a reboot is reported on the console", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      let boots = 0;
      const served = await serve({ handle: answer("hello"), port: 0, boot: async () => {
        if (++boots === 2) throw new SyntaxError("a typo");
        return async () => {};
      } });
      await served.reboot();
      await served.close();
      expect(error).toHaveBeenCalledWith(new SyntaxError("a typo"));
    } finally {
      error.mockRestore();
    }
  });

  test("a response that runs past the grace, as a stream, has its connection closed: the backend stops anyway", async () => {
    const backend = testBackend();
    const served = await serve({
      handle: (_request, response) => { response.writeHead(200).write("the start of a stream that never ends"); },
      port: 0,
      boot: backend.boot,
      grace: 20
    });
    // The stream has started: a request that the server has not yet taken would end with the server, and the grace would cut nothing.
    const started = await fetch(url(served.port));
    const running = started.text().then(() => "answered", () => "cut");

    await served.close();

    expect(await running).toBe("cut");
    expect(backend.done).toEqual(["boot 1", "stop 1", "stopped 1"]);
    // The backend knows when the grace ends: its stop waits until then at most.
    expect(backend.graces.map(grace => [grace.overAtStart, grace.signal.aborted])).toEqual([[false, true]]);
  });

  test("close leaves no timer behind: nothing keeps the process alive once the server stopped", async () => {
    const timers = () => process.getActiveResourcesInfo().filter(resource => resource === "Timeout").length;
    const before = timers();
    const served = await serve({ handle: answer("hello"), port: 0, boot: testBackend().boot });

    await served.close();

    expect(timers()).toBe(before);
  });

  test("close twice closes once; after it, a reboot boots nothing, and a rebootAtNextRequest stops nothing", async () => {
    const backend = testBackend();
    const served = await serve({ handle: answer("hello"), port: 0, boot: backend.boot });

    expect(served.close()).toBe(served.close());
    await served.close();
    expect(await served.reboot()).toBeUndefined();
    expect(await served.rebootAtNextRequest({})).toBeUndefined();

    expect(backend.done).toEqual(["boot 1", "stop 1", "stopped 1"]);
  });

  test("a port in use: serve fails, and stops the backend that it booted", async () => {
    const first = await serve({ handle: answer("first"), port: 0, boot: testBackend().boot });
    const backend = testBackend();

    await expect(serve({ handle: answer("second"), port: first.port, boot: backend.boot })).rejects.toThrow("EADDRINUSE");

    expect(backend.done).toEqual(["boot 1", "stop 1", "stopped 1"]);
    await first.close();
  });
});

describe("serve, a backend that boots at a request", () => {
  test("with bootAtFirstRequest, the first request boots the backend, with no variables over those of the process, then the server serves it", async () => {
    const backend = testBackend();
    const served = await serve({ handle: answer("hello"), port: 0, boot: backend.boot, bootAtFirstRequest: true });
    expect(backend.done).toEqual([]);

    expect(await (await fetch(url(served.port))).text()).toBe("hello");
    expect(await (await fetch(url(served.port))).text()).toBe("hello");

    expect([backend.done, backend.variables]).toEqual([["boot 1"], [{}]]);
    await served.close();
  });

  test("rebootAtNextRequest stops the backend at once, and the next request boots it again, with the variables given", async () => {
    const backend = testBackend();
    const served = await serve({ handle: answer("hello"), port: 0, boot: backend.boot, bootAtFirstRequest: true });
    await fetch(url(served.port));

    expect(await served.rebootAtNextRequest({ DATA_DIRECTORY: "tmp/e2e/1" })).toBeUndefined();
    expect(backend.done).toEqual(["boot 1", "stop 1", "stopped 1"]);
    expect(await (await fetch(url(served.port))).text()).toBe("hello");

    expect([backend.done, backend.variables]).toEqual([["boot 1", "stop 1", "stopped 1", "boot 2"], [{}, { DATA_DIRECTORY: "tmp/e2e/1" }]]);
    await served.close();
  });

  test("the stop of rebootAtNextRequest waits for no request, and lets the turns and the reactions of the backend end until the grace ends", async () => {
    const done: string[] = [];
    const graces: boolean[] = [];
    const served = await serve({
      handle: (_request, response) => { response.writeHead(200).write("the start of a stream that never ends"); },
      port: 0,
      bootAtFirstRequest: true,
      grace: 20,
      boot: async () => async (requestsDone, graceOver) => {
        graces.push(graceOver.aborted);
        await requestsDone;
        done.push("no request to wait for");
        // A turn of a timer that never ends.
        await new Promise(resolve => { graceOver.addEventListener("abort", resolve); });
        done.push("the grace ended");
      }
    });
    const streaming = await fetch(url(served.port));

    expect(await served.rebootAtNextRequest({})).toBeUndefined();

    expect([graces, done]).toEqual([[false], ["no request to wait for", "the grace ended"]]);
    await streaming.body?.cancel();
    await served.close();
  });

  test("the stop of a backend whose turns and reactions ended waits for no grace, and leaves no timer behind", async () => {
    const timers = () => process.getActiveResourcesInfo().filter(resource => resource === "Timeout").length;
    const backend = testBackend();
    const served = await serve({ handle: answer("hello"), port: 0, boot: backend.boot, bootAtFirstRequest: true, grace: 60_000 });
    await rawly(served.port, "GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    const before = timers();

    expect(await served.rebootAtNextRequest({})).toBeUndefined();

    expect([backend.done, backend.graces.map(grace => [grace.overAtStart, grace.signal.aborted]), timers()]).toEqual([["boot 1", "stop 1", "stopped 1"], [[false, false]], before]);
    await served.close();
  });

  test("a rebootAtNextRequest that no request follows boots nothing: the next one stops nothing, and gives the variables of the next boot", async () => {
    const backend = testBackend();
    const served = await serve({ handle: answer("hello"), port: 0, boot: backend.boot, bootAtFirstRequest: true });

    expect(await served.rebootAtNextRequest({ DATA_DIRECTORY: "tmp/e2e/1" })).toBeUndefined();
    expect(await served.rebootAtNextRequest({ DATA_DIRECTORY: "tmp/e2e/2" })).toBeUndefined();
    expect(backend.done).toEqual([]);
    await fetch(url(served.port));

    expect([backend.done, backend.variables]).toEqual([["boot 1"], [{ DATA_DIRECTORY: "tmp/e2e/2" }]]);
    await served.close();
  });

  test("the requests that come during a boot at a request wait for it, and boot no other backend", async () => {
    const done: string[] = [];
    let booted: () => void = () => {};
    const served = await serve({
      handle: (request, response) => { done.push(`request ${String(request.url)}`); response.end(); },
      port: 0,
      bootAtFirstRequest: true,
      boot: async () => {
        done.push("boot");
        await new Promise<void>(resolve => { booted = resolve; });
        return async () => {};
      }
    });
    const started = Promise.all([requestStarts("/a"), requestStarts("/b")]);
    const answered = Promise.all([fetch(`${url(served.port)}a`), fetch(`${url(served.port)}b`)]);
    // The server has read both requests: one that it would serve now, it would have served once its promises are done.
    await started;
    await flushPromises();
    expect(done).toEqual(["boot"]);

    booted();
    await answered;
    expect(done.toSorted()).toEqual(["boot", "request /a", "request /b"]);
    await served.close();
  });

  test("a boot at a request that fails is reported, and each request gets a 500 until the next rebootAtNextRequest, which gives the error", async () => {
    const done: string[] = [];
    const reported: unknown[] = [];
    let boots = 0;
    const served = await serve({
      handle: answer("hello"),
      port: 0,
      bootAtFirstRequest: true,
      boot: async () => {
        done.push(`boot ${++boots}`);
        if (boots === 1) throw new SyntaxError("a typo");
        return async () => { done.push(`stop ${boots}`); };
      },
      reportError: error => { reported.push(error); }
    });

    expect((await fetch(url(served.port))).status).toBe(500);
    expect((await fetch(url(served.port))).status).toBe(500);
    expect(await served.rebootAtNextRequest({})).toEqual(new SyntaxError("a typo"));
    expect(await (await fetch(url(served.port))).text()).toBe("hello");
    expect(await served.rebootAtNextRequest({})).toBeUndefined();

    expect([done, reported]).toEqual([["boot 1", "boot 2", "stop 2"], [new SyntaxError("a typo")]]);
    await served.close();
  });

  test("a stop that fails at rebootAtNextRequest is reported: the next boot stops the backend first again, never two backends at once", async () => {
    const done: string[] = [];
    const reported: unknown[] = [];
    let boots = 0;
    let stops = 0;
    const served = await serve({
      handle: answer("hello"),
      port: 0,
      bootAtFirstRequest: true,
      boot: async () => {
        done.push(`boot ${++boots}`);
        return async () => {
          done.push(`stop ${boots}`);
          if (++stops === 1) throw new Error("a file that stays open");
        };
      },
      reportError: error => { reported.push(error); }
    });
    await fetch(url(served.port));

    expect(await served.rebootAtNextRequest({})).toBeUndefined();
    expect(await (await fetch(url(served.port))).text()).toBe("hello");

    expect([done, reported]).toEqual([["boot 1", "stop 1", "stop 1", "boot 2"], [new Error("a file that stays open")]]);
    await served.close();
  });

  test("holdBoot makes the boot at the next request wait until each function that it gave is called; it gives none once that boot started", async () => {
    const backend = testBackend();
    const served = await serve({ handle: answer("hello"), port: 0, boot: backend.boot, bootAtFirstRequest: true });
    const releaseFirst = served.holdBoot();
    const releaseSecond = served.holdBoot();

    const started = requestStarts("/");
    const answering = fetch(url(served.port)).then(response => response.text());
    await started;
    await flushPromises();
    expect(served.holdBoot()).toBeUndefined();
    releaseFirst?.();
    await flushPromises();
    expect(backend.done).toEqual([]);
    releaseSecond?.();

    expect(await answering).toBe("hello");
    expect(backend.done).toEqual(["boot 1"]);
    await served.close();
  });

  test("holdBoot gives none when the backend boots at once", async () => {
    const served = await serve({ handle: answer("hello"), port: 0, boot: testBackend().boot });

    expect(served.holdBoot()).toBeUndefined();
    await served.close();
  });

  test("rebootAtNextRequest and close end the waits that they find: the boot that waited boots, then stops", async () => {
    const backend = testBackend();
    const served = await serve({ handle: answer("hello"), port: 0, boot: backend.boot, bootAtFirstRequest: true });
    served.holdBoot();
    const started = requestStarts("/");
    const answering = fetch(url(served.port)).then(response => response.text());
    await started;

    expect(await served.rebootAtNextRequest({})).toBeUndefined();
    expect(await answering).toBe("hello");
    expect(backend.done).toEqual(["boot 1", "stop 1", "stopped 1"]);

    served.holdBoot();
    const startedAgain = requestStarts("/");
    const answeringAgain = fetch(url(served.port)).then(response => response.text());
    await startedAgain;
    await served.close();

    expect(await answeringAgain).toBe("hello");
    expect(backend.done).toEqual(["boot 1", "stop 1", "stopped 1", "boot 2", "stop 2", "stopped 2"]);
  });
});

/** A raw request on a new connection, and all that the server writes until it closes the connection. */
async function rawly(port: number, text: string): Promise<string> {
  const socket = connect(port, "127.0.0.1");
  let received = "";
  socket.on("data", chunk => { received += String(chunk); });
  await new Promise((resolve, reject) => { socket.on("error", reject).on("close", resolve).write(text); });
  return received;
}

/** The next request of this path that a server of this process reads, as Node tells it on the channel http.server.request.start. */
function requestStarts(path: string): Promise<void> {
  return new Promise(resolve => {
    const started = (message: unknown) => {
      if ((message as { request: IncomingMessage }).request.url !== path) return;
      unsubscribe("http.server.request.start", started);
      resolve();
    };
    subscribe("http.server.request.start", started);
  });
}

/** The socket of the next connection that a server of this process takes, as Node tells it on the channel net.server.socket. */
function nextServerSocket(): Promise<NetSocket> {
  return new Promise(resolve => {
    const taken = (message: unknown) => {
      unsubscribe("net.server.socket", taken);
      resolve((message as { socket: NetSocket }).socket);
    };
    subscribe("net.server.socket", taken);
  });
}

const HANDSHAKE = "GET /socket HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";

/** A route that accepts each upgrade, as a socket controller does: it echoes what the client sends, and keeps what it saw. */
function echoRoute(wanted: Partial<Connection> = {}) {
  const seen = { requests: [] as Request[], closes: 0, sockets: [] as (Socket | undefined)[] };
  const route = async (request: Request) => {
    seen.requests.push(request);
    const socket: Socket | undefined = upgradeOf(request)?.accept({
      pingMs: 60_000,
      maxSize: 1000,
      onMessage: text => { socket?.send(`echo ${text}`); },
      onClose: () => { seen.closes++; },
      ...wanted
    });
    seen.sockets.push(socket);
    return new Response(null);
  };
  return { seen, route };
}

/** A client that opens a WebSocket on the server, with what it receives, and how it closed. */
async function opened(port: number, path = "/socket", options: ConstructorParameters<typeof WsClient>[2] = {}) {
  const socket = new WsClient(`ws://127.0.0.1:${port}${path}`, options);
  const received: string[] = [];
  socket.on("message", data => { received.push((data as Buffer).toString()); });
  const closed = new Promise<{ code: number; reason: string }>(resolve => { socket.on("close", (code, reason) => { resolve({ code, reason: String(reason) }); }); });
  await new Promise((resolve, reject) => { socket.once("open", resolve).once("error", reject); });
  return { socket, received, closed };
}

describe("serve, the WebSockets", () => {
  afterEach(() => { delete process.env.ORIGIN; });

  test("a request that asks for a WebSocket goes to the route, whose socket controller accepts the upgrade: the client and the server talk", async () => {
    const { seen, route } = echoRoute();
    const served = await serve({ handle: answer("hello"), route, port: 0, boot: testBackend().boot });
    const client = await opened(served.port, "/socket?room=1", { headers: { "x-client": "test" } });

    client.socket.send("hello");

    await expect.poll(() => client.received).toEqual(["echo hello"]);
    const [request] = seen.requests;
    expect([request.method, request.url, request.headers.get("x-client"), request.headers.get("upgrade")]).toEqual(["GET", `http://127.0.0.1:${served.port}/socket?room=1`, "test", "websocket"]);
    client.socket.close(1000, "done");
    expect(await client.closed).toEqual({ code: 1000, reason: "done" });
    await expect.poll(() => seen.closes).toBe(1);
    // The signal of the request aborts when its connection ends.
    await expect.poll(() => request.signal.aborted).toBe(true);
    // Once the connection closes, the socket sends nothing.
    seen.sockets[0]?.send("too late");
    await served.close();
  });

  test("the server closes a socket as its controller says, with a code and its reason", async () => {
    const { seen, route } = echoRoute({ onMessage: () => { seen.sockets[0]?.close(4000, "bye"); } });
    const served = await serve({ handle: answer("hello"), route, port: 0, boot: testBackend().boot });
    const client = await opened(served.port);

    client.socket.send("leave");

    expect(await client.closed).toEqual({ code: 4000, reason: "bye" });
    await served.close();
  });

  test("what the client sends before the upgrade goes to the WebSocket, once it opens", async () => {
    const { seen, route } = echoRoute();
    const { promise: routing, resolve: routed } = Promise.withResolvers<void>();
    const { promise: accepting, resolve: accept } = Promise.withResolvers<void>();
    const served = await serve({
      handle: answer("hello"),
      route: async request => {
        routed();
        await accepting;
        return route(request);
      },
      port: 0,
      boot: testBackend().boot
    });
    const socket = connect(served.port, "127.0.0.1");
    let received = "";
    // Each byte as one character: the frames of the server are not UTF-8.
    socket.on("data", (chunk: Buffer) => { received += chunk.toString("latin1"); });
    socket.write(HANDSHAKE);
    await routing;
    // A text frame "hi" of a client, masked with a key of zeros, which the computer gives the server before the route accepts the upgrade.
    await new Promise(resolve => { socket.write(Buffer.from([0x81, 0x82, 0, 0, 0, 0, 0x68, 0x69]), resolve); });
    accept();

    await expect.poll(() => received.endsWith("\r\n\r\n\x81\x07echo hi")).toBe(true);
    expect(received).toMatch(/^HTTP\/1\.1 101 Switching Protocols\r\n/);
    socket.destroy();
    await expect.poll(() => seen.closes).toBe(1);
    await served.close();
  });

  test("a connection that fails before the upgrade aborts the signal of its request", async () => {
    const requests: Request[] = [];
    const served = await serve({
      handle: answer("hello"),
      route: request => { requests.push(request); return new Promise(() => {}); },
      port: 0,
      boot: testBackend().boot
    });
    const socket = connect(served.port, "127.0.0.1");
    socket.write(HANDSHAKE);
    await expect.poll(() => requests).toHaveLength(1);

    socket.resetAndDestroy();

    await expect.poll(() => requests[0].signal.aborted).toBe(true);
    await served.close();
  });

  test("the request has the address of the origin that ORIGIN gives, as @marko/run reads it", async () => {
    process.env.ORIGIN = "https://example.com";
    const { seen, route } = echoRoute();
    const served = await serve({ handle: answer("hello"), route, port: 0, boot: testBackend().boot });
    const client = await opened(served.port);

    expect(seen.requests[0].url).toBe("https://example.com/socket");
    client.socket.close();
    await served.close();
  });

  test("the server closes the socket of a client that sends a binary message (1003), or a message larger than the controller takes (1009)", async () => {
    const { seen, route } = echoRoute({ maxSize: 10 });
    const served = await serve({ handle: answer("hello"), route, port: 0, boot: testBackend().boot });

    const binary = await opened(served.port);
    binary.socket.send(Buffer.from([1, 2, 3]));
    expect(await binary.closed).toEqual({ code: 1003, reason: "The messages are text" });

    const large = await opened(served.port);
    large.socket.send("more than ten bytes");
    expect((await large.closed).code).toBe(1009);
    await expect.poll(() => seen.closes).toBe(2);
    await served.close();
  });

  test("a socket that closes leaves no timer behind: the pings stop", async () => {
    const intervals = vi.spyOn(globalThis, "setInterval");
    const cleared = vi.spyOn(globalThis, "clearInterval");
    try {
      const { seen, route } = echoRoute({ pingMs: 21 });
      const served = await serve({ handle: answer("hello"), route, port: 0, boot: testBackend().boot });
      const client = await opened(served.port);
      const pings = intervals.mock.calls.findIndex(([, every]) => every === 21);

      client.socket.close();
      await client.closed;
      await expect.poll(() => seen.closes).toBe(1);

      expect(cleared).toHaveBeenCalledWith(intervals.mock.results[pings].value);
      await served.close();
    } finally {
      intervals.mockRestore();
      cleared.mockRestore();
    }
  });

  test("the server pings the client: a client that answers stays, one that did not answer the last ping is gone, and its socket closes", async () => {
    const { seen, route } = echoRoute({ pingMs: 20 });
    const served = await serve({ handle: answer("hello"), route, port: 0, boot: testBackend().boot });

    const answering = await opened(served.port);
    let pings = 0;
    answering.socket.on("ping", () => { pings += 1; });
    const silent = await opened(served.port, "/socket", { autoPong: false });

    expect((await silent.closed).code).toBe(1006);
    // Two more pings: the client that answers each one stays.
    const before = pings;
    await expect.poll(() => pings).toBeGreaterThanOrEqual(before + 2);
    expect(answering.socket.readyState).toBe(WsClient.OPEN);
    expect(seen.closes).toBe(1);
    answering.socket.close();
    await served.close();
  });

  test("a route that does not accept the upgrade gives its response, which the server writes, then it closes the connection", async () => {
    const served = await serve({
      handle: answer("hello"),
      route: async () => Response.json({ title: "Not you" }, { status: 403, headers: { "x-reason": "key", connection: "keep-alive", "content-length": "1", "transfer-encoding": "chunked" } }),
      port: 0,
      boot: testBackend().boot
    });

    const received = await rawly(served.port, HANDSHAKE);

    expect(received).toBe('HTTP/1.1 403 Forbidden\r\ncontent-type: application/json\r\nx-reason: key\r\ncontent-length: 19\r\nconnection: close\r\n\r\n{"title":"Not you"}');
    await served.close();
  });

  test("a status without a name is written without one", async () => {
    const served = await serve({ handle: answer("hello"), route: async () => new Response(null, { status: 499 }), port: 0, boot: testBackend().boot });

    expect(await rawly(served.port, HANDSHAKE)).toBe("HTTP/1.1 499 \r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
    await served.close();
  });

  test("no route answers: a 404, as by default", async () => {
    const routed = await serve({ handle: answer("hello"), route: async () => undefined, port: 0, boot: testBackend().boot });
    expect(await rawly(routed.port, HANDSHAKE)).toMatch(/^HTTP\/1\.1 404 Not Found\r\n/);
    await routed.close();

    const plain = await serve({ handle: answer("hello"), port: 0, boot: testBackend().boot });
    expect(await rawly(plain.port, HANDSHAKE)).toMatch(/^HTTP\/1\.1 404 Not Found\r\n/);
    await plain.close();
  });

  test("a route that fails is reported, and its connection closes", async () => {
    const reported: unknown[] = [];
    const served = await serve({
      handle: answer("hello"),
      route: () => Promise.reject(new Error("broken")),
      port: 0,
      boot: testBackend().boot,
      reportError: error => { reported.push(error); }
    });

    expect(await rawly(served.port, HANDSHAKE)).toBe("");
    expect(reported).toEqual([new Error("broken")]);
    await served.close();
  });

  test("a response whose body fails is reported, and its connection closes", async () => {
    const reported: unknown[] = [];
    const served = await serve({
      handle: answer("hello"),
      route: async () => new Response(new ReadableStream({ start: stream => { stream.error(new Error("broken body")); } }), { status: 403 }),
      port: 0,
      boot: testBackend().boot,
      reportError: error => { reported.push(error); }
    });

    expect(await rawly(served.port, HANDSHAKE)).toBe("");
    expect(reported).toEqual([new Error("broken body")]);
    await served.close();
  });

  test("a request for a WebSocket that a request of the web cannot hold gets a 400, which the route never sees: the server serves on", async () => {
    const { seen, route } = echoRoute();
    const served = await serve({ handle: answer("hello"), route, port: 0, boot: testBackend().boot });
    const upgrade = HANDSHAKE.slice(HANDSHAKE.indexOf("Connection:"));

    // An address without a host, a host that no address takes, a method that fetch refuses.
    for (const start of ["GET // HTTP/1.1\r\nHost: localhost", "GET /socket HTTP/1.1\r\nHost: a b", "TRACE /socket HTTP/1.1\r\nHost: localhost"]) {
      expect(await rawly(served.port, `${start}\r\n${upgrade}`)).toBe("HTTP/1.1 400 Bad Request\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
    }

    expect(seen.requests).toEqual([]);
    expect(await (await fetch(url(served.port))).text()).toBe("hello");
    await served.close();
  });

  test("a request that is not a WebSocket gets no socket: ws answers it", async () => {
    const { seen, route } = echoRoute();
    const served = await serve({ handle: answer("hello"), route, port: 0, boot: testBackend().boot });

    const received = await rawly(served.port, "GET /socket HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");

    expect(received).toMatch(/^HTTP\/1\.1 400 Bad Request\r\n/);
    expect(seen.sockets).toEqual([undefined]);
    await served.close();
  });

  test("the signal of a request that asks for an upgrade aborts when the client leaves, before the route answers", async () => {
    const requests: Request[] = [];
    const served = await serve({
      handle: answer("hello"),
      route: request => { requests.push(request); return new Promise(() => {}); },
      port: 0,
      boot: testBackend().boot
    });
    const socket = connect(served.port, "127.0.0.1");
    socket.write(HANDSHAKE);
    await expect.poll(() => requests).toHaveLength(1);

    socket.destroy();

    await expect.poll(() => requests[0].signal.aborted).toBe(true);
    await served.close();
  });

  test("an upgrade that comes during a reboot waits for the new backend", async () => {
    const done: string[] = [];
    let booted: () => void = () => {};
    let boots = 0;
    const served = await serve({
      handle: answer("hello"),
      route: async () => { done.push("upgrade"); return new Response(null, { status: 204 }); },
      port: 0,
      boot: async () => {
        done.push(`boot ${++boots}`);
        if (boots === 2) await new Promise<void>(resolve => { booted = resolve; });
        return async () => { done.push("stop"); };
      }
    });
    const rebooting = served.reboot();
    await expect.poll(() => done).toEqual(["boot 1", "stop", "boot 2"]);

    const taken = nextServerSocket();
    const received = rawly(served.port, HANDSHAKE);
    // The server has read the request of the upgrade: one that it would answer now, it would have answered once its promises are done.
    const serverSide = await taken;
    await expect.poll(() => serverSide.bytesRead).toBe(HANDSHAKE.length);
    await flushPromises();
    expect(done).toEqual(["boot 1", "stop", "boot 2"]);
    booted();

    expect(await received).toMatch(/^HTTP\/1\.1 204 No Content\r\n/);
    await rebooting;
    expect(done).toEqual(["boot 1", "stop", "boot 2", "upgrade"]);
    await served.close();
  });

  test("an upgrade whose boot at a request failed gets a 500, which the route never sees", async () => {
    const { seen, route } = echoRoute();
    const served = await serve({
      handle: answer("hello"),
      route,
      port: 0,
      bootAtFirstRequest: true,
      boot: async () => { throw new SyntaxError("a typo"); },
      reportError: () => {}
    });

    expect(await rawly(served.port, HANDSHAKE)).toMatch(/^HTTP\/1\.1 500 Internal Server Error\r\n/);
    expect(seen.requests).toEqual([]);
    await served.close();
  });

  test("close takes no new connection, and the requests that it waits for end with the sockets, which the backend closes as it stops", async () => {
    const { seen, route } = echoRoute();
    const done: string[] = [];
    const served = await serve({
      handle: answer("hello"),
      route,
      port: 0,
      boot: async () => async requestsDone => {
        // The backend closes its sockets as it stops, as a socket controller does when the events of its context end.
        for (const socket of seen.sockets) socket?.close(1001, "The server stops");
        await requestsDone;
        done.push("stopped");
      }
    });
    const client = await opened(served.port);

    const closing = served.close();
    await flushPromises();
    // The server takes no new connection: the computer refuses it, or, behind the network of WSL, which answers for a few milliseconds
    // more, resets it.
    let taken = false;
    const taking = () => { taken = true; };
    subscribe("net.server.socket", taking);
    await expect(rawly(served.port, HANDSHAKE)).rejects.toThrow(/ECONNREFUSED|ECONNRESET/);
    unsubscribe("net.server.socket", taking);
    expect(taken).toBe(false);

    expect(await client.closed).toEqual({ code: 1001, reason: "The server stops" });
    await closing;
    expect([done, seen.closes]).toEqual([["stopped"], 1]);
  });

  test("a socket that the backend leaves open past the grace has its connection closed: its controller hears it, and the backend stops", async () => {
    const { seen, route } = echoRoute();
    const backend = testBackend();
    const served = await serve({ handle: answer("hello"), route, port: 0, boot: backend.boot, grace: 20 });
    const client = await opened(served.port);

    await served.close();

    expect([backend.done, seen.closes]).toEqual([["boot 1", "stop 1", "stopped 1"], 1]);
    expect(await client.closed).toEqual({ code: 1006, reason: "" });
  });

  test("an upgrade that comes while the server closes, on a connection that the server still has, gets a 503: the server closes the connection", async () => {
    let respond: (() => void) | undefined;
    const served = await serve({
      handle: (request, response) => { respond = () => { response.end("first"); }; },
      route: async () => new Response(null, { status: 204 }),
      port: 0,
      boot: testBackend().boot
    });
    const socket = connect(served.port, "127.0.0.1");
    let received = "";
    socket.on("data", chunk => { received += String(chunk); });
    const ended = new Promise(resolve => { socket.on("close", resolve); });
    socket.write("GET /first HTTP/1.1\r\nHost: localhost\r\n\r\n");
    await expect.poll(() => respond).toBeDefined();

    // The server closes as soon as close is called: the upgrade that comes then finds it closing.
    const closing = served.close();
    socket.write(HANDSHAKE);
    // Node gives the server an upgrade as soon as it reads it, before the response to the request before it: the 503 closes the
    // connection, as an upgrade would take it. The request before it ends only then. The tests wait for the 503, not for a time: a
    // response that ended before the server read the upgrade would free the connection, which the server would close with the upgrade
    // unread, and the client would lose what it had not read yet.
    await expect.poll(() => received).not.toBe("");
    respond?.();
    await ended;

    expect(received).toBe("HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
    await closing;
  });
});

describe("stopOnSignalsAndErrors", () => {
  const setUp = (close: () => Promise<void>) => {
    const signals = new EventEmitter();
    const exits: number[] = [];
    const reported: unknown[] = [];
    stopOnSignalsAndErrors(close, { events: signals, exit: code => { exits.push(code); }, reportError: error => { reported.push(error); } });
    return { signals, exits, reported };
  };
  /** What the server reports of an error that nothing handled. */
  const unhandled = (error: unknown) => new Error("The server stops: nothing handled this error.", { cause: error });

  test("SIGTERM (docker stop), SIGINT (Ctrl+C), or the IPC channel that closes (the worker of the end-to-end tests that ends) closes the server, then ends the process with 0", async () => {
    for (const signal of ["SIGTERM", "SIGINT", "disconnect"]) {
      let closed = false;
      const { signals, exits } = setUp(async () => { closed = true; });
      signals.emit(signal);
      await expect.poll(() => exits).toEqual([0]);
      expect(closed).toBe(true);
    }
  });

  test("a close that fails is reported, and the process ends with 1", async () => {
    const failure = new Error("stuck");
    const { signals, exits, reported } = setUp(() => Promise.reject(failure));
    signals.emit("SIGTERM");
    await expect.poll(() => exits).toEqual([1]);
    expect(reported).toEqual([failure]);
  });

  test("a second signal, a second or more after the first, ends the process at once, with 1", () => {
    vi.useFakeTimers();
    try {
      const { signals, exits } = setUp(() => new Promise(() => {}));
      signals.emit("SIGINT");
      vi.advanceTimersByTime(999);
      signals.emit("SIGINT");
      expect(exits).toEqual([]);
      vi.advanceTimersByTime(1);
      signals.emit("SIGINT");
      expect(exits).toEqual([1]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a signal that comes twice at once counts once: the process group gets it, and npm passes it on to the server", async () => {
    const closing = Promise.withResolvers<void>();
    const { signals, exits } = setUp(() => closing.promise);
    signals.emit("SIGTERM");
    signals.emit("SIGTERM");
    expect(exits).toEqual([]);
    closing.resolve();
    await expect.poll(() => exits).toEqual([0]);
  });

  test.for(["unhandledRejection", "uncaughtException"])("an error that nothing handled (%s) is reported, closes the server as a signal does, then ends the process with 1", async event => {
    const failure = new Error("lost");
    let closed = false;
    const { signals, exits, reported } = setUp(async () => { closed = true; });
    signals.emit(event, failure);
    await expect.poll(() => exits).toEqual([1]);
    expect([closed, reported]).toEqual([true, [unhandled(failure)]]);
    expect((reported[0] as Error).cause).toBe(failure);
  });

  test("each error that comes while the server closes is reported, and closes nothing more: the process ends with 1, after a signal too", async () => {
    const closing = Promise.withResolvers<void>();
    let closes = 0;
    const { signals, exits, reported } = setUp(() => { closes++; return closing.promise; });
    signals.emit("SIGTERM");
    signals.emit("unhandledRejection", "first");
    signals.emit("uncaughtException", "second");
    signals.emit("SIGTERM");
    closing.resolve();
    await expect.poll(() => exits).toEqual([1]);
    expect([closes, reported]).toEqual([1, [unhandled("first"), unhandled("second")]]);
  });

  test("a close that fails after an error that nothing handled is reported too, and the process ends with 1", async () => {
    const failure = new Error("stuck");
    const { signals, exits, reported } = setUp(() => Promise.reject(failure));
    signals.emit("unhandledRejection", "lost");
    await expect.poll(() => exits).toEqual([1]);
    expect(reported).toEqual([unhandled("lost"), failure]);
  });

  test("without options: the signals and the errors of the process, process.exit, and the console", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const signals = new EventEmitter();
      stopOnSignalsAndErrors(() => Promise.reject(new Error("stuck")), { events: signals });
      signals.emit("SIGTERM");
      await expect.poll(() => exit.mock.calls).toEqual([[1]]);
      expect(error).toHaveBeenCalledWith(new Error("stuck"));

      const events = ["SIGTERM", "SIGINT", "disconnect", "unhandledRejection", "uncaughtException"] as const;
      const listeners = (event: (typeof events)[number]) => process.listeners(event).length;
      const before = events.map(listeners);
      stopOnSignalsAndErrors(async () => {});
      expect(events.map(listeners)).toEqual(before.map(count => count + 1));
      for (const event of events) process.removeListener(event, process.listeners(event).at(-1) as never);
    } finally {
      exit.mockRestore();
      error.mockRestore();
    }
  });
});

describe("answerTheEndToEndTests", () => {
  /** The IPC channel of the process that started the server: what the server sent on it. */
  const testChannel = (connected = true) => {
    const channel = Object.assign(new EventEmitter(), { connected, sent: [] as unknown[], send: (message: unknown) => { channel.sent.push(message); return true; } });
    return channel;
  };
  /** A server that keeps what the tests ask of it: the boot that a rebootAtNextRequest ends gives what the test says, and holdBoot holds it or not. */
  const testServed = ({ booted, held = true }: { booted?: unknown; held?: boolean } = {}) => {
    const done: unknown[] = [];
    const served = {
      port: 4321,
      rebootAtNextRequest: async (variables: Readonly<Record<string, string>>) => {
        done.push(variables);
        return booted;
      },
      holdBoot: () => held ? () => { done.push("released"); } : undefined
    };
    return { done, served };
  };

  test("tells the port; then, at each rebootAtNextRequest, gives its variables to the server, and answers with the id of the message", async () => {
    const channel = testChannel();
    const { done, served } = testServed();
    answerTheEndToEndTests(served, channel);
    expect(channel.sent).toEqual([{ port: 4321 }]);

    channel.emit("message", { id: 1, kind: "rebootAtNextRequest", env: { DATA_DIRECTORY: "tmp/e2e/1" } });
    await expect.poll(() => channel.sent).toEqual([{ port: 4321 }, { id: 1 }]);
    channel.emit("message", { id: 2, kind: "rebootAtNextRequest", env: {} });
    await expect.poll(() => channel.sent).toEqual([{ port: 4321 }, { id: 1 }, { id: 2 }]);
    expect(done).toEqual([{ DATA_DIRECTORY: "tmp/e2e/1" }, {}]);
  });

  test.for([[new SyntaxError("a typo"), "a typo"], ["lost", "'lost'"]])("the answer of a rebootAtNextRequest says why the boot that it ends failed: %s", async ([error, why]) => {
    const channel = testChannel();
    answerTheEndToEndTests(testServed({ booted: error }).served, channel);
    channel.emit("message", { id: 1, kind: "rebootAtNextRequest", env: {} });
    await expect.poll(() => channel.sent).toEqual([{ port: 4321 }, { id: 1, failed: why }]);
  });

  test("holdBoot says that the boot waits, until a releaseBoot with the id of its message comes: it ends the wait, once", () => {
    const channel = testChannel();
    const { done, served } = testServed();
    answerTheEndToEndTests(served, channel);

    channel.emit("message", { id: 1, kind: "holdBoot" });
    expect(channel.sent).toEqual([{ port: 4321 }, { id: 1, held: true }]);
    channel.emit("message", { id: 2, kind: "releaseBoot" });
    expect(done).toEqual([]);
    channel.emit("message", { id: 1, kind: "releaseBoot" });
    channel.emit("message", { id: 1, kind: "releaseBoot" });
    expect(done).toEqual(["released"]);
  });

  test("holdBoot says when the boot started already: nothing waits", () => {
    const channel = testChannel();
    const { done, served } = testServed({ held: false });
    answerTheEndToEndTests(served, channel);

    channel.emit("message", { id: 1, kind: "holdBoot" });
    channel.emit("message", { id: 1, kind: "releaseBoot" });
    expect([channel.sent, done]).toEqual([[{ port: 4321 }, { id: 1, held: false }], []]);
  });

  test("a message of another kind does nothing: it boots nothing, answers nothing, and ends no wait of the boot", async () => {
    const channel = testChannel();
    const { done, served } = testServed();
    answerTheEndToEndTests(served, channel);
    channel.emit("message", { id: 1, kind: "holdBoot" });
    for (const message of [{ id: 1 }, { id: 1, kind: "reboot" }, { id: 1, rebootAtNextRequest: {} }, "reboot", "a text", null]) channel.emit("message", message);
    await flushPromises();
    expect([done, channel.sent]).toEqual([[], [{ port: 4321 }, { id: 1, held: true }]]);
  });

  test("once the channel closed, the server says nothing more", async () => {
    const channel = testChannel(false);
    const { done, served } = testServed();
    answerTheEndToEndTests(served, channel);
    channel.emit("message", { id: 1, kind: "rebootAtNextRequest", env: {} });
    await expect.poll(() => done).toEqual([{}]);
    await flushPromises();
    expect(channel.sent).toEqual([]);
  });

  test("a server without an IPC channel, as that of npm start in production, listens to nothing and boots nothing", () => {
    const channel = Object.assign(new EventEmitter(), { connected: false, send: undefined });
    const { done, served } = testServed();
    answerTheEndToEndTests(served, channel);
    expect([channel.listenerCount("message"), done]).toEqual([0, []]);
  });
});
