import type { DomainEvent } from "../DomainEvent.js";
import type { ContextEvents } from "./ContextEvents.js";
import { errorResponseOf, problem } from "./Controller.js";
import type { MessageBus } from "./MessageBus.js";
import { reportToConsole, type ReportError } from "./ReportError.js";
import { InvalidInputError, MalformedBodyError, MAX_BODY_SIZE, Request } from "./Request.js";
import type { RequestEvents } from "./RequestEvents.js";
import { upgradeOf } from "./upgrades.js";

/** The key of a WebSocket that a client sends: 16 bytes, in base64. */
const WEBSOCKET_KEY = /^[+/0-9A-Za-z]{22}==$/;

/** The largest pingMs and maxSize: Node runs a longer timer every millisecond, and ws reads the size as a 32-bit integer. */
const MAX_LIMIT = 2 ** 31 - 1;

/** The code of a WebSocket that closes because the server stops: its client comes back to the next one. */
const GOING_AWAY = 1001;
/** The code of a WebSocket that closes because the controller cannot go on: an error that it could not write, or that ends the socket. */
const INTERNAL_ERROR = 1011;

/**
 * A message that the server writes in a socket: the name of an event and its data, which CAITS writes in JSON, `{ "event": …, "data": … }`,
 * as a server-sent event names it.
 */
export type SocketMessage = { readonly event: string; readonly data: unknown };

/** The value of the JSON of a message of the client: a text that is not JSON is a MalformedBodyError, a 400, as a body that is not JSON. */
function contentOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new MalformedBodyError("The message is not JSON");
  }
}

/**
 * What comes before the socket opens: an event that a handler published, the output of the opening, or its error; or the text of an
 * event of the connection, which came before the socket opened.
 */
type Item = { readonly event: DomainEvent } | { readonly output: unknown } | { readonly error: unknown } | { readonly text: string };

/**
 * Answers a request that asks for a WebSocket: it turns the request into an input DTO, the opening, sends it to the message bus, and
 * opens the socket. Then it writes events in the socket, and sends each message of the client to the message bus, as an input DTO.
 * - `follows` says which events it writes: those that the handlers of its connection publish ("connection"), those of the opening and of
 *   the messages; or those of every request of its context ("context"), after the output of the opening, the state at the start. An event
 *   of the context may come while the handler reads the state, and be in it already: `stateHolds` says so, and the socket does not write
 *   it again.
 * - A request whose handshake is not that of a WebSocket (`Upgrade: websocket`, `Sec-WebSocket-Version: 13`, a `Sec-WebSocket-Key` of 16
 *   bytes in base64) gets a 400 before anything runs. A `pingMs` or a `maxSize` that is not a whole number above 0, up to 2^31 - 1, is an
 *   internal error, which is reported, before anything runs too.
 * - The socket opens at the first event that it writes, or at the output of the opening (`toOutputMessage`); a socket of the context opens
 *   at the output, the state, which it writes first. Until then, an error is a response, as a Controller gives it (`toErrorResponse`): the
 *   request of a client that may not open a socket is refused with its problem. A request that asks for no WebSocket gets a 426.
 * - Each message that the server writes is `{ event, data }` (`SocketMessage`), which CAITS writes in JSON.
 * - Each message of the client is JSON, which CAITS reads: its value gives an input DTO (`toMessageDto`), that of a use case of its
 *   context, as the opening is that of its own. A message that is not JSON gets a problem of 400. The answer of its handler is a message
 *   (`toAnswer`), and its error too (`toErrorMessage`): the socket stays open. By default, a socket takes no message: each one gets a
 *   problem.
 * - Once the socket opened, an error of the opening, or of the controller as it writes an event (`toMessage`, `toOutputMessage`,
 *   `stateHolds`), goes in the socket (`toErrorMessage`), which closes (1011). An error that `toErrorMessage` cannot write is reported,
 *   with the error of `toErrorMessage`, and the socket closes. A message that comes once the socket closes goes nowhere.
 * - It gives the bus a signal with each DTO, the opening and the messages: the signal aborts when the socket closes, whoever closes it,
 *   and the handlers read it in their RequestContext. The handler of each DTO reads a signal of its own, which follows the socket while
 *   the DTO runs: what it listens to leaves with its DTO.
 * - The socket closes when the backend stops (1001), at a `docker stop` or when `caits dev` reloads the code: the events of its context
 *   end (`ContextEvents.signal` aborts), and its client connects again, to the next backend.
 * - The server pings the client every `pingMs`: a client that did not answer the last ping is gone, and its socket closes. A message
 *   larger than `maxSize` closes the socket (1009), a binary message too (1003).
 * - It reads the request through the Request of CAITS, which gives the content of the body at each call.
 */
export abstract class SocketController<Dto extends object, Output> {
  /** The events that it writes: those of its connection, or those of its context. */
  protected readonly follows: "connection" | "context" = "connection";
  /** How often the server pings the client, in milliseconds: a whole number above 0, up to 2^31 - 1. */
  protected readonly pingMs: number = 30_000;
  /** The largest message that the client may send, in bytes: 1 MB by default, as the body of a request. A whole number above 0, up to 2^31 - 1. */
  protected readonly maxSize: number = MAX_BODY_SIZE;

  constructor(
    private bus: MessageBus,
    private requestEvents: RequestEvents,
    private contextEvents: ContextEvents,
    protected readonly reportError: ReportError = reportToConsole
  ) {}

  /** The input DTO of the opening, from the request that asks for the socket. */
  protected abstract toDto(request: Request): Dto | Promise<Dto>;

  /** The message of an event in the socket, `{ event, data }`: nothing writes nothing. */
  protected abstract toMessage(event: DomainEvent): SocketMessage | undefined;

  /** The message of the output of the opening: the state at the start of a socket of the context. Nothing writes nothing. */
  protected abstract toOutputMessage(output: Output): SocketMessage | undefined;

  /**
   * The input DTO of a message of the client, the value of its JSON: that of a use case of its context. A socket takes no message by
   * default.
   */
  protected toMessageDto(_message: unknown): object | Promise<object> {
    throw new InvalidInputError("This socket takes no message");
  }

  /** The message of the answer of the handler to a message of the client (the value of its JSON): nothing by default. */
  protected toAnswer(_output: unknown, _message: unknown): SocketMessage | undefined {
    return undefined;
  }

  /**
   * The message of an error in the socket, of a message of the client (the value of its JSON, none when it is not JSON) or of the opening:
   * the problem that `toErrorResponse` gives, in an event "problem", `{ "event": "problem", "data": … }`, as a server-sent event names it.
   */
  protected async toErrorMessage(error: unknown, request: Request, _message?: unknown): Promise<SocketMessage> {
    const response = await this.toErrorResponse(error, request);
    const data: unknown = await response.json();
    return { event: "problem", data };
  }

  /** The response to an error before the socket opens: as a Controller gives it. A controller answers its own errors first. */
  protected toErrorResponse(error: unknown, _request: Request): Response | Promise<Response> {
    return errorResponseOf(error, this.reportError);
  }

  /**
   * Whether the state at the start of a socket of the context holds an event that came before it already: the socket writes it only when
   * the state does not hold it. A state holds no event by default.
   */
  protected stateHolds(_state: Output, _event: DomainEvent): boolean {
    return false;
  }

  /** Answers a request of the web: the methods of the controller read it through the Request of CAITS. */
  async handle(received: globalThis.Request): Promise<Response> {
    try {
      return await this.respond(received, new Request(received));
    } catch (failure) {
      // A response to an error that fails too: the answer of a Controller.
      return errorResponseOf(failure, this.reportError);
    }
  }

  private async respond(received: globalThis.Request, request: Request): Promise<Response> {
    const upgrade = upgradeOf(received);
    if (upgrade === undefined) {
      const refusal = problem(426, "upgrade-required", "Upgrade required", "This address takes a WebSocket");
      refusal.headers.set("upgrade", "websocket");
      return refusal;
    }
    this.checkLimits();
    if (!isHandshake(request)) {
      const refusal = problem(400, "invalid-websocket-handshake", "Invalid WebSocket handshake", "A WebSocket asks with Upgrade: websocket, Sec-WebSocket-Version: 13, and a Sec-WebSocket-Key of 16 bytes in base64");
      refusal.headers.set("sec-websocket-version", "13");
      return refusal;
    }
    let dto: Dto;
    try {
      dto = await this.toDto(request);
    } catch (error) {
      return this.toErrorResponse(error, request);
    }
    const queue: Item[] = [];
    let wake: () => void = () => {};
    // The socket closes, whoever closes it: the handlers of the connection see their client leave.
    const closed = new AbortController();
    const signal = AbortSignal.any([request.signal, closed.signal]);
    // Before the socket opens, a socket of the connection writes each event as it comes: the first text that it writes opens the socket.
    // A socket of the context keeps its events, which its state may hold.
    let take: (item: Item) => void = item => {
      let kept = item;
      if (this.follows === "connection" && "event" in item) {
        try {
          const message = this.toMessage(item.event);
          if (message === undefined) return;
          kept = { text: JSON.stringify(message) };
        } catch (error) {
          // No one reads what the handler does next: it stops.
          closed.abort();
          kept = { error };
        }
      }
      queue.push(kept);
      wake();
    };
    const stopListening = (this.follows === "connection" ? this.requestEvents : this.contextEvents).subscribe(event => { take({ event }); });
    const answering = this.bus.send(dto, { signal }).then(output => ({ output }), (error: unknown) => ({ error }));
    void answering.then(item => {
      // The output of the opening of a socket of the context is its start: it goes first, below.
      if (this.follows === "connection") take(item);
    });
    // A socket of the connection waits for what comes first; one of the context, for its start; both, until the client leaves.
    const { promise: left, resolve: leftNow } = Promise.withResolvers<undefined>();
    request.signal.addEventListener("abort", () => { leftNow(undefined); });
    if (request.signal.aborted) leftNow(undefined);
    const first = await Promise.race([
      this.follows === "connection" ? new Promise<Item>(resolve => { wake = () => { resolve(queue[0]); }; if (queue.length > 0) wake(); }) : answering,
      left
    ]);
    if (first === undefined || "error" in first) {
      stopListening();
      // No one reads it: 499, as servers write in their logs a client that left.
      return first === undefined ? new Response(null, { status: 499 }) : this.toErrorResponse(first.error, request);
    }
    // A socket of the context starts with its state, the output of the opening. The events that came before it may be in it already.
    const early = new Set(queue);
    if (this.follows === "context") queue.unshift(first);

    let open = true;
    const end = () => {
      open = false;
      stopListening();
      closed.abort();
    };
    // A message that comes once the socket closes, as ws gives them until the end of the close, goes nowhere.
    const socket = upgrade.accept({ pingMs: this.pingMs, maxSize: this.maxSize, onMessage: text => { if (open) void receive(text); }, onClose: end });
    if (socket === undefined) {
      // The client left, or the server answered it already: its request was not a WebSocket.
      end();
      return new Response(null, { status: 499 });
    }
    const shut = (code: number, reason: string) => {
      end();
      socket.close(code, reason);
    };
    // An error ends the socket with its event; when the controller cannot write the event, it reports both errors.
    const fail = async (error: unknown) => {
      end();
      try {
        socket.send(JSON.stringify(await this.toErrorMessage(error, request)));
      } catch (failure) {
        this.reportError(error);
        this.reportError(failure);
      }
      socket.close(INTERNAL_ERROR, "Internal error");
    };
    const write = (message: SocketMessage | undefined) => {
      if (message !== undefined) socket.send(JSON.stringify(message));
    };
    // A message gets the answer of its handler, or its error: the socket stays open, unless the controller cannot write the error.
    const receive = async (text: string) => {
      let answer: SocketMessage | undefined;
      let message: unknown;
      try {
        message = contentOf(text);
        answer = this.toAnswer(await this.bus.send(await this.toMessageDto(message), { signal }), message);
      } catch (error) {
        try {
          answer = await this.toErrorMessage(error, request, message);
        } catch (failure) {
          this.reportError(error);
          this.reportError(failure);
          shut(INTERNAL_ERROR, "Internal error");
        }
      }
      if (open) write(answer);
    };
    take = item => {
      if (!open) return;
      try {
        if ("text" in item) {
          socket.send(item.text);
        } else if ("event" in item) {
          if (!(early.has(item) && this.stateHolds((first as { readonly output: Output }).output, item.event))) write(this.toMessage(item.event));
        } else if ("error" in item) {
          void fail(item.error);
        } else {
          write(this.toOutputMessage(item.output as Output));
        }
      } catch (error) {
        void fail(error);
      }
    };
    for (const item of queue.splice(0)) take(item);
    // A socket closes with the events of its context, as the backend stops.
    const { signal: stopping } = this.contextEvents;
    stopping.addEventListener("abort", () => { shut(GOING_AWAY, "The server stops"); }, { signal: closed.signal });
    if (stopping.aborted) shut(GOING_AWAY, "The server stops");
    // The connection is a WebSocket now: the server writes no response.
    return new Response(null);
  }

  /** Refuses a pingMs or a maxSize that the server cannot keep. */
  private checkLimits(): void {
    for (const [name, value, unit] of [["pingMs", this.pingMs, "milliseconds"], ["maxSize", this.maxSize, "bytes"]] as const) {
      if (!(Number.isInteger(value) && value > 0 && value <= MAX_LIMIT)) throw new Error(`${this.constructor.name}.${name} is ${value}, but it is a whole number of ${unit} above 0, up to ${MAX_LIMIT}`);
    }
  }
}

/** Whether a request asks for a WebSocket as the norm says: the upgrade to websocket, its version 13, and a key of 16 bytes. */
function isHandshake({ headers }: Request): boolean {
  const protocols = String(headers.get("upgrade")).split(",").map(protocol => protocol.trim().toLowerCase());
  return protocols.includes("websocket") && headers.get("sec-websocket-version") === "13" && WEBSOCKET_KEY.test(String(headers.get("sec-websocket-key")));
}
