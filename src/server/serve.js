// The HTTP server of an app, for `npm start` (entry.ts) and for `caits dev` (adapter.js). JavaScript, not TypeScript: `caits dev` loads
// it with Node, which strips no types in node_modules, where a project installs the kernel.
import { createServer, STATUS_CODES } from "node:http";
import { finished } from "node:stream";
import { inspect } from "node:util";
import { WebSocketServer } from "ws";
import { ADDRESS } from "./ports.js";

/** @import { IncomingMessage, ServerResponse } from "node:http" */
/** @import { AddressInfo } from "node:net" */
/** @import { Duplex } from "node:stream" */
/** @import { WebSocket } from "ws" */
/** @import { Connection, Socket, Upgrade } from "../messaging/upgrades.js" */

/**
 * What stops the backend: its rooms and its timers, then, once the requests that the server serves are done (the promise), what its
 * container built. The signal aborts when the grace ends: the backend waits for its turns and its reactions until then at most.
 * @typedef {(requestsDone: Promise<unknown>, graceOver: AbortSignal) => Promise<void>} Stop
 */

/**
 * @typedef {object} ServeOptions
 * @property {(request: IncomingMessage, response: ServerResponse) => void} handle The requests: the pages, the handlers, the files.
 * @property {(request: Request, incoming: IncomingMessage) => Promise<Response | undefined | void>} [route] The requests that ask to
 *   upgrade their connection to a WebSocket, as the router answers them: the socket controller of the route accepts the upgrade that the
 *   server offers with the request, and the server writes the response of a route that does not, then closes the connection. No route,
 *   a 404: by default, for each one.
 * @property {number} port The port, 0 for any free port.
 * @property {(variables: Readonly<Record<string, string>>) => Stop | Promise<Stop>} boot Boots the backend, with these variables over
 *   those of the process, and gives what stops it.
 * @property {boolean} [bootAtFirstRequest] Boots the backend at the first request, not before the server listens: the server of the
 *   end-to-end tests, whose tests give the variables of each boot. False by default.
 * @property {number} [grace] How long the requests, the turns of the timers and the reactions that run may still run once the server
 *   stops, and the turns and the reactions once `rebootAtNextRequest` stops the backend, in milliseconds: 10 s by default.
 * @property {(error: unknown) => void} [reportError] Reports a boot that fails at a reboot or at a request, a stop that fails at a reboot,
 *   a handler or a route that fails: the console by default.
 */

/** What stops no backend: that of a reboot whose boot failed, or of a server whose backend boots at the next request. */
const NO_STOP = async () => {};

/** Where a request of the web holds the upgrade that the server offers: messaging/upgrades.ts names the same symbol, for the controllers. */
const UPGRADE = Symbol.for("caits.upgrade");

/** The text of a message of a WebSocket, whose UTF-8 ws checked. */
const TEXT = new TextDecoder();

/** No route answers the requests that ask for a WebSocket. */
const NO_ROUTE = () => Promise.resolve(undefined);

/** The headers that the server writes itself, when it answers a request that asked for an upgrade: the connection then closes. */
const OWN_HEADERS = new Set(["connection", "content-length", "transfer-encoding"]);

/**
 * The request of the web of a request that asks for an upgrade: its address, at the origin that ORIGIN gives, as @marko/run reads it, or
 * at its host; its method, its headers, and a signal that aborts when its connection ends. It throws when a request of the web cannot
 * hold it: an address without a host (`//`), a host that no address takes, a method that fetch refuses (TRACE).
 * @param {IncomingMessage} incoming
 * @param {AbortSignal} signal
 */
function requestOf(incoming, signal) {
  const distinct = /** @type {[string, string[]][]} */ (Object.entries(incoming.headersDistinct));
  const headers = new Headers(distinct.flatMap(([name, values]) => values.map(value => /** @type {[string, string]} */ ([name, value]))));
  return new Request(new URL(String(incoming.url), process.env.ORIGIN ?? `http://${incoming.headers.host}`), { method: incoming.method, headers, signal });
}

/**
 * Writes a response on the connection of a request that asked for an upgrade, which the server did not upgrade, then closes it.
 * @param {Duplex} connection
 * @param {Response} response
 */
async function answer(connection, response) {
  const body = Buffer.from(await response.arrayBuffer());
  const lines = [`HTTP/1.1 ${response.status} ${STATUS_CODES[response.status] ?? ""}`];
  for (const [name, value] of response.headers) if (!OWN_HEADERS.has(name)) lines.push(`${name}: ${value}`);
  lines.push(`content-length: ${body.length}`, "connection: close", "", "");
  connection.end(Buffer.concat([Buffer.from(lines.join("\r\n")), body]));
}

/**
 * Turns the connection of a request into a WebSocket, as the socket controller of its route asks: nothing when the client left, or when
 * its request is not a WebSocket, which ws answers itself. The WebSocket stays in `sockets` until it closes.
 * @param {IncomingMessage} incoming
 * @param {Duplex} connection
 * @param {Buffer} head
 * @param {Connection} wanted
 * @param {Set<WebSocket>} sockets
 * @returns {Socket | undefined}
 */
function open(incoming, connection, head, { pingMs, maxSize, onMessage, onClose }, sockets) {
  /** @type {WebSocket | undefined} */
  let socket;
  new WebSocketServer({ noServer: true, maxPayload: maxSize }).handleUpgrade(incoming, connection, head, opened => { socket = opened; });
  if (socket === undefined) return undefined;
  const ws = socket;
  sockets.add(ws);
  // A client that did not answer the last ping is gone: its connection closes.
  let alive = true;
  const pings = setInterval(() => {
    if (!alive) {
      ws.terminate();
      return;
    }
    alive = false;
    ws.ping();
  }, pingMs);
  ws.on("pong", () => { alive = true; });
  ws.on("message", (data, binary) => {
    if (binary) ws.close(1003, "The messages are text");
    else onMessage(TEXT.decode(/** @type {Buffer} */ (data)));
  });
  // A connection that fails closes: its close tells it.
  ws.onerror = () => {};
  ws.once("close", () => {
    sockets.delete(ws);
    clearInterval(pings);
    onClose();
  });
  return {
    send: text => { ws.send(text); },
    close: (code, reason) => { ws.close(code, reason); }
  };
}

/**
 * Boots the backend, then serves the requests on the port.
 * - `reboot` stops the backend, then boots it again (`caits dev` does it when its code changes): never two backends at once. A request
 *   that comes meanwhile waits for the new backend. A boot that fails is reported: the server serves on, and the next reboot boots again.
 *   The reboot gives the error of the boot, or undefined.
 * - With `bootAtFirstRequest`, the backend boots at the first request, with no variables over those of the process. `rebootAtNextRequest`
 *   stops the backend, then the next request boots it again, with the variables given. Its stop lets the turns of the timers and the
 *   reactions to the events end, until the grace ends, but no request: it cuts no first turn of a timer that the boot started. The
 *   request that boots the backend, and those that come meanwhile, wait for the boot. A boot that fails is reported, and each request until the next `rebootAtNextRequest` gets a 500: no
 *   backend serves it. `rebootAtNextRequest` gives the error of the boot at a request that it ends, or undefined. A stop that fails is
 *   reported, and the next boot stops the backend first again.
 * - `holdBoot` makes the boot at the next request wait until the function that it gives is called, and gives undefined once that boot
 *   started, or when no boot waits for a request. `rebootAtNextRequest` and `close` call the functions that they find.
 * - A request that asks to upgrade its connection to a WebSocket goes to `route`: the socket controller of its route accepts the upgrade,
 *   and the server pings the client, which answers or is gone. The response of a route that does not accept it is written, and closes
 *   the connection. A request that a request of the web cannot hold (an address without a host, a method that fetch refuses) gets a 400.
 * - A handler or a route that fails is reported, and the server serves on.
 * - `close` serves no new request, stops the backend (which ends its feeds and closes its sockets, then stops its timers), lets the
 *   requests that run end (after the grace, it closes their connections, and the backend waits no more), then releases what the backend
 *   built. The connection of a request that ends closes. A request that comes meanwhile on a connection that still serves another gets
 *   a 503, which closes the connection, as a request that asks for an upgrade. A reboot after it boots nothing, and a
 *   `rebootAtNextRequest` stops nothing.
 * @param {ServeOptions} options
 */
export async function serve({ handle, route = NO_ROUTE, port, boot, bootAtFirstRequest = false, grace = 10_000, reportError = error => { console.error(error); } }) {
  let stop = bootAtFirstRequest ? NO_STOP : await boot({});
  /** @type {Promise<void>} the reboots and the boots at a request, one after the other */
  let reboots = Promise.resolve();
  /**
   * The variables of the boot that the next request starts, until that request comes: from the start of a server whose backend boots at
   * the first request, and after each rebootAtNextRequest.
   * @type {Readonly<Record<string, string>> | undefined}
   */
  let nextBoot = bootAtFirstRequest ? {} : undefined;
  /**
   * The boot at a request since the start or the last rebootAtNextRequest, once its request came: its error, or undefined.
   * @type {Promise<unknown> | undefined}
   */
  let bootAtRequest;
  /**
   * What the boot at the next request waits for, and the function that ends each wait.
   * @type {Map<Promise<void>, () => void>}
   */
  let holds = new Map();
  const releaseHolds = () => {
    for (const release of holds.values()) release();
    holds = new Map();
  };
  /** Stops the backend. A reboot lets no request end: no grace. */
  const stopNow = async () => {
    await stop(Promise.resolve(), AbortSignal.abort());
    stop = NO_STOP;
  };
  /**
   * Stops the backend, and lets the turns of its timers and its reactions to the events end until the grace ends, but no request: they
   * would hold the stop as long as a stream lasts.
   */
  const stopWithGrace = async () => {
    const graceOver = new AbortController();
    const cut = setTimeout(() => { graceOver.abort(); }, grace);
    try {
      await stop(Promise.resolve(), graceOver.signal);
      stop = NO_STOP;
    } finally {
      clearTimeout(cut);
    }
  };
  /**
   * Stops the backend, then boots it again with these variables: never two backends at once. Gives the error of the stop or of the boot,
   * which it reports, or undefined.
   * @param {Readonly<Record<string, string>>} variables
   */
  const restart = async variables => {
    try {
      await stopNow();
      stop = await boot(variables);
      return undefined;
    } catch (error) {
      reportError(error);
      return error;
    }
  };
  /**
   * What a request waits for before the server serves it: the backend, which the request boots when the backend boots at the next
   * request. Gives the error of a boot at a request that failed: no backend serves the request.
   * @returns {Promise<unknown>}
   */
  const backendReady = () => {
    if (nextBoot !== undefined) {
      const variables = nextBoot;
      const held = [...holds.keys()];
      nextBoot = undefined;
      bootAtRequest = reboots.then(() => Promise.all(held)).then(() => restart(variables));
      reboots = bootAtRequest.then(() => {});
    }
    return bootAtRequest ?? reboots.then(() => undefined);
  };
  /** @type {Promise<void> | undefined} */
  let closing;
  /**
   * The WebSockets that are open: the server counts their connections no more once it upgraded them, and its close does not wait for
   * them.
   * @type {Set<WebSocket>}
   */
  const sockets = new Set();
  const server = createServer((request, response) => {
    if (closing) {
      response.writeHead(503, { connection: "close" }).end();
      return;
    }
    // A response that ends while the server closes frees its connection: the server closes it. A stream that started before said that
    // the connection stays open, and the client would keep it until its own delay, a few seconds, which the close would wait for.
    response.once("finish", () => { if (closing) server.closeIdleConnections(); });
    // A handler that throws is reported: its request gets a 500, or, once its response started, its connection closes.
    void backendReady().then(failed => {
      if (failed === undefined) handle(request, response);
      else response.writeHead(500).end();
    }).catch((/** @type {unknown} */ error) => {
      reportError(error);
      if (response.headersSent) response.destroy();
      else response.writeHead(500).end();
    });
  });
  server.on("upgrade", (/** @type {IncomingMessage} */ incoming, /** @type {Duplex} */ connection, /** @type {Buffer} */ head) => {
    // The signal of the request aborts when its connection ends, or fails: finished hears its errors, for good.
    const left = new AbortController();
    finished(connection, () => { left.abort(); });
    // A client that ends its connection is gone: the server closes its side too. What a client sends before the upgrade waits in the
    // connection, for the WebSocket.
    connection.once("end", () => { connection.destroy(); });
    let upgraded = false;
    /** @type {Upgrade} */
    const upgrade = {
      accept: wanted => {
        upgraded = true;
        return open(incoming, connection, head, wanted, sockets);
      }
    };
    /** The response of the route, which the server writes unless the route took the upgrade. */
    const respond = async () => {
      if (closing) return new Response(null, { status: 503 });
      if (await backendReady() !== undefined) return new Response(null, { status: 500 });
      /** @type {Request} */
      let request;
      try {
        request = requestOf(incoming, left.signal);
      } catch {
        // A request that no route can read: the client asks for nothing that the app answers.
        return new Response(null, { status: 400 });
      }
      Object.defineProperty(request, UPGRADE, { value: upgrade });
      return await route(request, incoming) ?? new Response(null, { status: 404 });
    };
    // A route that fails, or a response that the server cannot write, is reported, and its connection closes.
    respond().then(async response => { if (!upgraded) await answer(connection, response); }).catch((/** @type {unknown} */ error) => {
      reportError(error);
      connection.destroy();
    });
  });
  try {
    await new Promise((resolve, reject) => { server.once("error", reject).listen(port, ADDRESS, () => { resolve(undefined); }); });
  } catch (error) {
    await stop(Promise.resolve(), AbortSignal.abort());
    throw error;
  }
  return {
    port: /** @type {AddressInfo} */ (server.address()).port,
    /** @returns {Promise<unknown>} */
    reboot: () => {
      /** @type {Promise<unknown>} */
      const rebooted = reboots.then(() => closing ? undefined : restart({}));
      reboots = rebooted.then(() => {});
      return rebooted;
    },
    /**
     * @param {Readonly<Record<string, string>>} variables
     * @returns {Promise<unknown>}
     */
    rebootAtNextRequest: variables => {
      releaseHolds();
      const ended = bootAtRequest;
      nextBoot = variables;
      bootAtRequest = undefined;
      /** @type {Promise<unknown>} */
      const rebooted = reboots.then(async () => {
        if (!closing) await stopWithGrace().catch(reportError);
        return ended;
      });
      reboots = rebooted.then(() => {});
      return rebooted;
    },
    /** @returns {(() => void) | undefined} */
    holdBoot: () => {
      if (nextBoot === undefined) return undefined;
      /** @type {PromiseWithResolvers<void>} */
      const held = Promise.withResolvers();
      const release = () => { held.resolve(); };
      holds.set(held.promise, release);
      return release;
    },
    /** @returns {Promise<void>} */
    close: () => (closing ??= (async () => {
      releaseHolds();
      await reboots;
      const requestsDone = Promise.all([
        new Promise(resolve => { server.close(() => { resolve(undefined); }); }),
        ...[...sockets].map(ws => new Promise(resolve => { ws.once("close", resolve); }))
      ]);
      const graceOver = new AbortController();
      const cut = setTimeout(() => {
        server.closeAllConnections();
        for (const ws of sockets) ws.terminate();
        graceOver.abort();
      }, grace);
      await stop(requestsDone, graceOver.signal);
      clearTimeout(cut);
    })())
  };
}

/**
 * @typedef {object} StopOptions
 * @property {{ on(event: "SIGTERM" | "SIGINT" | "disconnect" | "unhandledRejection" | "uncaughtException", listener: (error: unknown) => void): unknown }} [events]
 *   Where the signals, and the errors that nothing handled, come: the process by default.
 * @property {(code: number) => void} [exit] Ends the process: process.exit by default.
 * @property {(error: unknown) => void} [reportError] Reports an error that nothing handled, and a close that fails: the console by default.
 */

/** How long after the first signal a second one ends the process at once, in milliseconds. */
const SECOND_SIGNAL_MS = 1000;

/**
 * Closes the server, then ends the process. On SIGTERM (`docker stop`) or SIGINT (Ctrl+C), it ends with 0 when the close succeeds, 1 when
 * it fails. A second signal, a second or more after the first, ends it at once, with 1. A signal often comes twice at once: Ctrl+C
 * reaches each process of the group of the terminal, and npm, in `npm start`, passes it on to the server. It counts once.
 * An error that nothing handled, a promise that fails without a catch or an error that a callback throws, is reported, and closes the
 * server the same way; the process then ends with 1. Node would end at once, and cut the requests that run; a server that served on would
 * keep what the error left half done. Docker starts again a container that ends so, when its compose says `restart: unless-stopped`. An
 * error that comes while the server closes is reported too, and the process ends with 1.
 * A server that a process started with an IPC channel, as each worker of the end-to-end tests starts one, closes the same way as on
 * SIGTERM when the channel closes: when that process ends, even killed, no server outlives it with its port. A server without the
 * channel, as that of `npm start` in production, never sees it close.
 * @param {() => Promise<void>} close
 * @param {StopOptions} [options]
 */
export function stopOnSignalsAndErrors(close, { events = process, exit = code => process.exit(code), reportError = error => { console.error(error); } } = {}) {
  /** @type {number | undefined} */
  let stoppedAt;
  let failed = false;
  const stop = () => {
    stoppedAt = Date.now();
    close().then(() => { exit(failed ? 1 : 0); }, error => {
      reportError(error);
      exit(1);
    });
  };
  const stopOnSignal = () => {
    if (stoppedAt === undefined) stop();
    else if (Date.now() - stoppedAt >= SECOND_SIGNAL_MS) exit(1);
  };
  const stopOnError = (/** @type {unknown} */ error) => {
    reportError(new Error("The server stops: nothing handled this error.", { cause: error }));
    failed = true;
    if (stoppedAt === undefined) stop();
  };
  events.on("SIGTERM", stopOnSignal);
  events.on("SIGINT", stopOnSignal);
  events.on("disconnect", stopOnSignal);
  events.on("unhandledRejection", stopOnError);
  events.on("uncaughtException", stopOnError);
}

/**
 * @typedef {object} TestsChannel The IPC channel of the process that started the server, if one did: `process` by default.
 * @property {(message: object) => boolean} [send]
 * @property {boolean} connected
 * @property {(event: "message", listener: (message: unknown) => void) => unknown} on
 */

/**
 * The server that the end-to-end tests start, one for each worker of Playwright, with an IPC channel (`@ingenioz-it/caits/testing/e2e`):
 * it says on which port it listens, then does what each message of the tests asks, as its kind says, and answers it with its id.
 * - `rebootAtNextRequest` stops the backend, and the next request boots it again, with the variables of the message (`env`) over those of
 *   the server. The answer gives why the boot that it ends failed, if it did.
 * - `holdBoot` makes that boot wait until a `releaseBoot` with the id of the message comes. The answer says whether the boot waits, or
 *   started already. A `releaseBoot` gets no answer.
 * A message of another kind does nothing.
 * A server without the channel, as that of `npm start` in production, does nothing of it: no request can reboot it.
 * @param {{ port: number; rebootAtNextRequest: (variables: Readonly<Record<string, string>>) => Promise<unknown>; holdBoot: () => (() => void) | undefined }} served
 * @param {TestsChannel} [channel]
 */
export function answerTheEndToEndTests(served, channel = process) {
  const { send } = channel;
  if (!send) return;
  /** @param {object} message */
  const tell = message => { if (channel.connected) send.call(channel, message); };
  /**
   * What releases each boot that waits, by the id of the message that asked for it.
   * @type {Map<unknown, () => void>}
   */
  const holds = new Map();
  tell({ port: served.port });
  channel.on("message", message => {
    // A message that is not an object has none of the fields that the server reads.
    /** @type {Record<string, unknown>} */
    const asked = Object.assign({}, message);
    const { id, kind } = asked;
    if (kind === "rebootAtNextRequest") {
      void served.rebootAtNextRequest(Object.assign({}, asked.env)).then(error => {
        tell(error === undefined ? { id } : { id, failed: error instanceof Error ? error.message : inspect(error) });
      });
    } else if (kind === "holdBoot") {
      const release = served.holdBoot();
      if (release) holds.set(id, release);
      tell({ id, held: release !== undefined });
    } else if (kind === "releaseBoot") {
      holds.get(id)?.();
      holds.delete(id);
    }
  });
}
