import { errorResponseOf, problem } from "./Controller.js";
import { answerOf } from "./ErrorResponses.js";
import type { MessageBus } from "./MessageBus.js";
import { reportToConsole, type ReportError } from "./ReportError.js";
import { answered, InvalidInputError, MalformedBodyError, MAX_BODY_SIZE, Request } from "./Request.js";
import type { Rooms } from "./Rooms.js";
import { upgradeOf } from "./upgrades.js";

/** The key of a WebSocket that a client sends: 16 bytes, in base64. */
const WEBSOCKET_KEY = /^[+/0-9A-Za-z]{22}==$/;

/** The largest pingMs and maxSize: Node runs a longer timer every millisecond, and ws reads the size as a 32-bit integer. */
const MAX_LIMIT = 2 ** 31 - 1;

/** The code of a WebSocket that closes because the controller cannot go on: an error that it could not write. */
const INTERNAL_ERROR = 1011;

/**
 * A message that the server writes in a socket: the name of an event and its data, which CAITS writes in JSON, `{ "event": …, "data": … }`,
 * as a server-sent event names it.
 */
export type SocketMessage = { readonly event: string; readonly data: unknown };

/** The text of a message that the server writes in a socket, its JSON: JSON gives no text for no message, and refuses a message that it cannot write. */
const textOf = (message: SocketMessage | undefined): string | undefined => JSON.stringify(message);

/** The value of the JSON of a message of the client: a text that is not JSON is a MalformedBodyError, a 400, as a body that is not JSON. */
function contentOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new MalformedBodyError("The message is not JSON");
  }
}

/**
 * Answers a request that asks for a WebSocket: it turns the request into an input DTO, the opening, sends it to the message bus, and
 * opens the socket. Then the socket gets the messages of the rooms that it joined, and the controller sends each message of the client
 * to the message bus, as an input DTO.
 * - The controller joins and leaves rooms with the request of the socket, in any of its methods: `this.rooms.join(request, room)`. An
 *   event controller writes the messages of a room. A room that the socket joined before it opened keeps its messages for it.
 * - A request whose handshake is not that of a WebSocket (`Upgrade: websocket`, `Sec-WebSocket-Version: 13`, a `Sec-WebSocket-Key` of 16
 *   bytes in base64) gets a 400 before anything runs. A `pingMs` or a `maxSize` that is not a whole number above 0, up to 2^31 - 1, is an
 *   internal error, which is reported, before anything runs too.
 * - The socket opens once the handler of the opening answered: it writes the message of its output (`toOutputMessage`), the state at the
 *   start, then the messages of its rooms. Until then, an error is a response, as a Controller gives it (`toErrorResponse`): the request
 *   of a client that may not open a socket is refused with its problem. A request that asks for no WebSocket gets a 426.
 * - Each message that the server writes is `{ event, data }` (`SocketMessage`), which CAITS writes in JSON: a message that JSON cannot
 *   write is an error of the method that gives it.
 * - Each message of the client is JSON, which CAITS reads: its value gives an input DTO (`toMessageDto`), that of a use case of its
 *   context, as the opening is that of its own. A message that is not JSON gets a problem of 400. The answer of its handler is a message
 *   (`toAnswer`), and its error too (`toErrorMessage`): the socket stays open. By default, a socket takes no message: each one gets a
 *   problem. An error that `toErrorMessage` cannot write is reported, with the error of `toErrorMessage`, and the socket closes (1011).
 *   A message that comes once the socket closes goes nowhere.
 * - A socket that closes leaves its rooms, and stops no handler. The socket closes when the backend stops (1001), at a `docker stop` or
 *   when `caits dev` reloads the code: its client connects again, to the next backend. A socket that the rooms close so ends at once:
 *   until its client answers the close, it gets no message, and its client's messages go nowhere.
 * - The server pings the client every `pingMs`: a client that did not answer the last ping is gone, and its socket closes. A message
 *   larger than `maxSize` closes the socket (1009), a binary message too (1003).
 * - It reads the request through the Request of CAITS, which gives the content of the body at each call. The kernel builds it once, for
 *   every socket: what belongs to one socket stays in its methods.
 */
export abstract class SocketController<Dto extends object, Output> {
  /** How often the server pings the client, in milliseconds: a whole number above 0, up to 2^31 - 1. */
  protected readonly pingMs: number = 30_000;
  /** The largest message that the client may send, in bytes: 1 MB by default, as the body of a request. A whole number above 0, up to 2^31 - 1. */
  protected readonly maxSize: number = MAX_BODY_SIZE;

  constructor(private readonly bus: MessageBus, protected readonly rooms: Rooms, protected readonly reportError: ReportError = reportToConsole) {}

  /** The input DTO of the opening, from the request that asks for the socket. */
  protected abstract toDto(request: Request): Dto | Promise<Dto>;

  /** The message of the output of the opening, the state at the start: nothing writes nothing. */
  protected abstract toOutputMessage(output: Output, request: Request): SocketMessage | undefined;

  /**
   * The input DTO of a message of the client, the value of its JSON: that of a use case of its context. A socket takes no message by
   * default.
   */
  protected toMessageDto(_message: unknown, _request: Request): object | Promise<object> {
    throw new InvalidInputError("This socket takes no message");
  }

  /** The message of the answer of the handler to a message of the client (the value of its JSON): nothing by default. */
  protected toAnswer(_output: unknown, _message: unknown, _request: Request): SocketMessage | undefined {
    return undefined;
  }

  /**
   * The message of an error of a message of the client (the value of its JSON, none when it is not JSON): the problem that
   * `toErrorResponse` gives, in an event "problem", `{ "event": "problem", "data": … }`, as a server-sent event names it.
   */
  protected async toErrorMessage(error: unknown, request: Request, _message?: unknown): Promise<SocketMessage> {
    const response = await this.toErrorResponse(error, request);
    const data: unknown = await response.json();
    return { event: "problem", data };
  }

  /**
   * The response to an error before the socket opens, as a Controller gives it: that of the error responses of its context, else that of
   * CAITS. A controller answers its own errors first.
   */
  protected toErrorResponse(error: unknown, request: Request): Response | Promise<Response> {
    return answerOf(this, error, request) ?? errorResponseOf(error, this.reportError);
  }

  /** Answers a request of the web: the methods of the controller read it through the Request of CAITS. */
  async handle(received: globalThis.Request): Promise<Response> {
    const request = new Request(received);
    try {
      return await this.respond(received, request);
    } catch (failure) {
      // A response to an error that fails too: the answer of a Controller.
      return errorResponseOf(failure, this.reportError);
    } finally {
      answered(request);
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
    let first: string | undefined;
    try {
      first = textOf(this.toOutputMessage(await this.bus.send(await this.toDto(request)) as Output, request));
    } catch (error) {
      return this.toErrorResponse(error, request);
    }
    let open = true;
    const end = () => {
      open = false;
      this.rooms.close(request);
    };
    // A message that comes once the socket closes, as ws gives them until the end of the close, goes nowhere.
    const socket = upgrade.accept({ pingMs: this.pingMs, maxSize: this.maxSize, onMessage: text => { if (open) void receive(text); }, onClose: end });
    if (socket === undefined) {
      // The client left, or the server answered it already: its request was not a WebSocket.
      end();
      return new Response(null, { status: 499 });
    }
    // A message gets the answer of its handler, or its error: the socket stays open, unless the controller cannot write the error.
    const receive = async (text: string) => {
      let answer: string | undefined;
      let message: unknown;
      try {
        message = contentOf(text);
        answer = textOf(this.toAnswer(await this.bus.send(await this.toMessageDto(message, request)), message, request));
      } catch (error) {
        try {
          answer = textOf(await this.toErrorMessage(error, request, message));
        } catch (failure) {
          this.reportError(error);
          this.reportError(failure);
          end();
          socket.close(INTERNAL_ERROR, "Internal error");
        }
      }
      if (open && answer !== undefined) socket.send(answer);
    };
    if (first !== undefined) socket.send(first);
    // A socket that the rooms close, as the backend stops or its client leaves, ends at once: its client may answer the close later.
    this.rooms.open(request, { send: text => { socket.send(text); }, close: (code, reason) => { end(); socket.close(code, reason); } });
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
