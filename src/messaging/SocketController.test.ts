import { describe, expect, test, vi } from "vitest";
import { InvalidInputError, problem } from "./Controller.js";
import { answer, giveAnswers } from "./ErrorResponses.js";
import { InProcessMessageBus } from "./InProcessMessageBus.js";
import { whenAnswered, type Request } from "./Request.js";
import { Rooms } from "./Rooms.js";
import { SocketController, type SocketMessage } from "./SocketController.js";
import { offerUpgrade, type Connection } from "./upgrades.js";
import { flushPromises } from "../testing/shared/time.js";

class Ask { constructor(readonly question: string) {} }
class Tell { constructor(readonly word: string) {} }

/** Joins the room of its question, and writes the number of words said so far; each message of the client tells a word. */
class TalkSocketController extends SocketController<Ask, number> {
  protected override readonly pingMs: number = 50;
  protected override readonly maxSize: number = 1000;

  protected toDto(request: Request): Ask {
    const question = new URL(request.url).searchParams.get("q");
    if (question === null) throw new InvalidInputError("no question");
    if (question === "secret") throw new RangeError("not that one");
    this.rooms.join(request, question);
    return new Ask(question);
  }

  protected toOutputMessage(output: number): SocketMessage | undefined {
    if (output < 0) throw new Error("cannot count");
    return output === 0 ? undefined : { event: "count", data: output };
  }

  protected override toMessageDto(message: unknown): object {
    const { word } = message as { word?: unknown };
    if (typeof word !== "string") throw new InvalidInputError("no word", [{ path: ["word"] }]);
    return new Tell(word);
  }

  protected override toAnswer(output: unknown, message: unknown): SocketMessage | undefined {
    return output === undefined ? undefined : { event: "answer", data: { message, output } };
  }

  protected override toErrorResponse(error: unknown, request: Request): Response | Promise<Response> {
    if (error instanceof RangeError) return Response.json({ title: error.message }, { status: 403 });
    if (error instanceof SyntaxError) throw new Error("cannot answer");
    return super.toErrorResponse(error, request);
  }
}

/** A socket that cannot write an error. */
class MuteErrorSocketController extends TalkSocketController {
  protected override toErrorMessage(): Promise<SocketMessage> {
    return Promise.reject(new Error("cannot explain"));
  }
}

/** A socket with the defaults: it writes nothing for the output, and takes no message. */
class PlainSocketController extends SocketController<Ask, number> {
  protected toDto(): Ask { return new Ask("plain"); }
  protected toOutputMessage(): SocketMessage | undefined { return undefined; }
}

/**
 * A socket that follows the rooms that its client names: it joins the room of all at its start, and a message joins a room once its
 * handler agreed, or leaves one.
 */
class FollowSocketController extends SocketController<Ask, number> {
  protected toDto(): Ask { return new Ask("follow"); }

  protected toOutputMessage(_output: number, request: Request): SocketMessage | undefined {
    this.rooms.join(request, "all");
    return undefined;
  }

  protected override toMessageDto(message: unknown, request: Request): object {
    const { join, leave } = message as { join?: string; leave?: string };
    if (leave !== undefined) this.rooms.leave(request, leave);
    return new Tell(join ?? "");
  }

  protected override toAnswer(output: unknown, message: unknown, request: Request): SocketMessage | undefined {
    const { join } = message as { join?: string };
    if (join !== undefined && output === "agreed") this.rooms.join(request, join);
    return undefined;
  }

  protected override async toErrorMessage(error: unknown, request: Request, message?: unknown): Promise<SocketMessage> {
    this.rooms.join(request, "errors");
    return super.toErrorMessage(error, request, message);
  }
}

type Handle = (dto: object, rooms: Rooms) => Promise<unknown>;

/** A controller over a bus whose handlers the test writes, with the rooms of the backend: a handler writes to a room, as an event controller does. */
function setUp(handle: Handle, type: new (...args: ConstructorParameters<typeof PlainSocketController>) => SocketController<Ask, number> = TalkSocketController) {
  const sent: object[][] = [];
  const reported: unknown[] = [];
  const reportError = (error: unknown) => { reported.push(error); };
  const rooms = new Rooms(reportError);
  const bus = new InProcessMessageBus();
  const record = (dto: object) => {
    sent.push([dto]);
    return handle(dto, rooms);
  };
  bus.subscribe(Ask, record);
  bus.subscribe(Tell, record);
  return { rooms, sent, reported, controller: new type(bus, rooms, reportError) };
}

/** The headers of a request that asks for a WebSocket, as a browser sends them. */
const HANDSHAKE = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" };

/**
 * A request that asks for a WebSocket, with the client that the upgrade gives: what it receives, each close that the server asked for,
 * and what it sends. An upgrade that the server cannot make gives no socket. The client takes its time to answer a close: the connection
 * ends when it leaves. The request aborts with the signal, as when its connection ends.
 */
function client(question?: string, { signal, refused = false, headers = {} }: { signal?: AbortSignal; refused?: boolean; headers?: Record<string, string> } = {}) {
  const request = new globalThis.Request(`http://localhost/talk${question === undefined ? "" : `?q=${question}`}`, { signal, headers: { ...HANDSHAKE, ...headers } });
  const state = {
    request,
    received: [] as string[],
    closed: [] as { code: number; reason: string }[],
    connection: undefined as Connection | undefined,
    send: (text: string) => { state.connection!.onMessage(text); },
    leave: () => { state.connection!.onClose(); }
  };
  offerUpgrade(request, {
    accept: connection => {
      state.connection = connection;
      return refused ? undefined : {
        send: text => { state.received.push(text); },
        close: (code, reason) => { state.closed.push({ code, reason }); }
      };
    }
  });
  return state;
}

const problemOf = (status: number, slug: string, title: string, detail?: string, extensions: object = {}) =>
  JSON.stringify({ event: "problem", data: { type: `urn:caits:problem:${slug}`, title, status, detail, ...extensions } });
/** The text of a message that the socket writes. */
const said = (word: string) => JSON.stringify({ event: "said", data: word });
const count = (words: number) => JSON.stringify({ event: "count", data: words });
const answered = (message: unknown, output: unknown) => JSON.stringify({ event: "answer", data: { message, output } });
/** The problem of an error that tells nothing: in a response, and in a message of the socket. */
const INTERNAL_PROBLEM = { type: "urn:caits:problem:internal-server-error", title: "Internal server error", status: 500 };
const internal = JSON.stringify({ event: "problem", data: INTERNAL_PROBLEM });

describe("SocketController", () => {
  test("opens the socket once the handler of the opening answered: it writes the message of its output, then the messages that its rooms received since it joined them, then the next ones", async () => {
    const { controller, sent, rooms, reported } = setUp(async (_dto, rooms) => {
      rooms.to("greet").emit("said", "Hello");
      await flushPromises();
      rooms.to("greet").emit("said", "world");
      return 2;
    });
    const talking = client("greet");

    const response = await controller.handle(talking.request);
    rooms.to("greet").emit("said", "!");
    rooms.to("another").emit("said", "elsewhere");

    expect([response.status, response.body]).toEqual([200, null]);
    expect(talking.received).toEqual([count(2), said("Hello"), said("world"), said("!")]);
    expect(talking.connection).toMatchObject({ pingMs: 50, maxSize: 1000 });
    expect(sent).toEqual([[new Ask("greet")]]);
    expect([talking.closed, reported]).toEqual([[], []]);
  });

  test("the server upgrades no connection while the handler of the opening runs", async () => {
    let open: (words: number) => void = () => {};
    const { controller } = setUp(() => new Promise(resolve => { open = resolve; }));
    const talking = client("greet");

    const handling = controller.handle(talking.request);
    await flushPromises();
    expect(talking.connection).toBeUndefined();
    open(1);
    await handling;

    expect(talking.received).toEqual([count(1)]);
  });

  test("by default, the server pings the client every 30 s, and takes messages of 1 MB at most", async () => {
    const { controller } = setUp(() => Promise.resolve(0), PlainSocketController);
    const talking = client("greet");

    await controller.handle(talking.request);

    expect(talking.connection).toMatchObject({ pingMs: 30_000, maxSize: 1024 * 1024 });
  });

  test("a pingMs and a maxSize of 2^31 - 1, the largest, are accepted", async () => {
    class LargestSocketController extends PlainSocketController {
      protected override readonly pingMs = 2 ** 31 - 1;
      protected override readonly maxSize = 2 ** 31 - 1;
    }
    const accepted = client("greet");

    const response = await setUp(() => Promise.resolve(1), LargestSocketController).controller.handle(accepted.request);

    expect(response.status).toBe(200);
    expect(accepted.connection).toMatchObject({ pingMs: 2 ** 31 - 1, maxSize: 2 ** 31 - 1 });
  });

  test.for(["WebSocket", "foo, websocket", "websocket , foo"])("accepts an upgrade that names the protocol in any case, among others: %s", async upgrade => {
    const { controller } = setUp(() => Promise.resolve(1));

    expect((await controller.handle(client("greet", { headers: { upgrade } }).request)).status).toBe(200);
  });

  test("an output with no message writes nothing: the socket opens all the same, and gets the messages of its rooms", async () => {
    const { controller, rooms } = setUp(() => Promise.resolve(0));
    const talking = client("greet");

    expect((await controller.handle(talking.request)).status).toBe(200);
    expect(talking.received).toEqual([]);
    rooms.to("greet").emit("said", "Hello");

    expect(talking.received).toEqual([said("Hello")]);
  });

  test("a request that asks for no WebSocket is refused, and sends nothing", async () => {
    const { controller, sent } = setUp(() => Promise.resolve(1));

    const response = await controller.handle(new globalThis.Request("http://localhost/talk?q=hello"));

    expect([response.status, response.headers.get("upgrade"), response.headers.get("content-type"), await response.json()]).toEqual([426, "websocket", "application/problem+json", {
      type: "urn:caits:problem:upgrade-required", title: "Upgrade required", status: 426, detail: "This address takes a WebSocket"
    }]);
    expect(sent).toEqual([]);
  });

  test("a request whose handshake is not that of a WebSocket is refused, before anything runs: Upgrade: websocket, Sec-WebSocket-Version: 13, a Sec-WebSocket-Key of 16 bytes", async () => {
    const refused: Record<string, string>[] = [
      { upgrade: "h2c" }, { "sec-websocket-version": "8" }, { "sec-websocket-key": "" }, { "sec-websocket-key": "c2hvcnQ=" },
      { "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==x" }, { "sec-websocket-key": "!dGhlIHNhbXBsZSBub25jZQ==" }
    ];
    for (const headers of refused) {
      const { controller, sent } = setUp(() => Promise.resolve(1));
      const talking = client("secret", { headers });

      const response = await controller.handle(talking.request);

      expect([response.status, response.headers.get("sec-websocket-version"), await response.json()]).toEqual([400, "13", {
        type: "urn:caits:problem:invalid-websocket-handshake",
        title: "Invalid WebSocket handshake",
        status: 400,
        detail: "A WebSocket asks with Upgrade: websocket, Sec-WebSocket-Version: 13, and a Sec-WebSocket-Key of 16 bytes in base64"
      }]);
      expect([sent, talking.connection]).toEqual([[], undefined]);
    }
  });

  test("a pingMs or a maxSize that is not a whole number above 0, up to 2^31 - 1, is refused with an internal error, before anything runs: the error says which", async () => {
    const cases: ["pingMs" | "maxSize", number, string][] = [
      ["pingMs", 0, "PingSocketController.pingMs is 0, but it is a whole number of milliseconds above 0, up to 2147483647"],
      ["pingMs", 1.5, "PingSocketController.pingMs is 1.5, but it is a whole number of milliseconds above 0, up to 2147483647"],
      ["pingMs", 2 ** 31, "PingSocketController.pingMs is 2147483648, but it is a whole number of milliseconds above 0, up to 2147483647"],
      ["maxSize", -1, "SizeSocketController.maxSize is -1, but it is a whole number of bytes above 0, up to 2147483647"],
      ["maxSize", Number.NaN, "SizeSocketController.maxSize is NaN, but it is a whole number of bytes above 0, up to 2147483647"]
    ];
    for (const [name, value, message] of cases) {
      const type = name === "pingMs"
        ? class PingSocketController extends PlainSocketController { protected override readonly pingMs = value; }
        : class SizeSocketController extends PlainSocketController { protected override readonly maxSize = value; };
      const { controller, sent, reported } = setUp(() => Promise.resolve(1), type);
      const talking = client("greet");

      const response = await controller.handle(talking.request);

      expect([response.status, await response.json()]).toEqual([500, INTERNAL_PROBLEM]);
      expect([sent, talking.connection]).toEqual([[], undefined]);
      expect(reported).toEqual([new Error(message)]);
    }
  });

  test("an error before the socket opens that the controller answers refuses the request with its problem, and reports nothing", async () => {
    const { controller, reported } = setUp(() => Promise.reject(new RangeError("refused")));
    const refused = client("greet");

    const response = await controller.handle(refused.request);

    expect([response.status, await response.json()]).toEqual([403, { title: "refused" }]);
    expect(refused.connection).toBeUndefined();
    expect(reported).toEqual([]);
  });

  test("an error before the socket opens that the controller does not answer is an internal error, which is reported", async () => {
    const { controller, reported } = setUp(() => Promise.reject(new Error("disk full")));

    const response = await controller.handle(client("greet").request);

    expect([response.status, await response.json()]).toEqual([500, INTERNAL_PROBLEM]);
    expect(reported).toEqual([new Error("disk full")]);
  });

  test("an output that it cannot write is an error before the socket opens: a response, and the server upgrades no connection", async () => {
    const { controller, reported } = setUp(() => Promise.resolve(-1));
    const refused = client("greet");

    const response = await controller.handle(refused.request);

    expect([response.status, refused.connection]).toEqual([500, undefined]);
    expect(reported).toEqual([new Error("cannot count")]);
  });

  test("an output message that JSON cannot write is an error before the socket opens too", async () => {
    const { controller, reported } = setUp(() => Promise.resolve(1), class extends PlainSocketController {
      protected override toOutputMessage(): SocketMessage | undefined { return { event: "count", data: 1n }; }
    });
    const refused = client("greet");

    const response = await controller.handle(refused.request);

    expect([response.status, refused.connection]).toEqual([500, undefined]);
    expect(reported).toEqual([new TypeError("Do not know how to serialize a BigInt")]);
  });

  test("a request that toDto refuses is a response, and sends nothing", async () => {
    const { controller, sent } = setUp(() => Promise.resolve(1));

    const invalid = await controller.handle(client().request);
    expect([invalid.status, await invalid.json()]).toEqual([422, { type: "urn:caits:problem:invalid-request-body", title: "Invalid request body", status: 422, detail: "no question" }]);
    expect((await controller.handle(client("secret").request)).status).toBe(403);
    expect(sent).toEqual([]);
  });

  test("a response to an error that fails too is the answer of a Controller", async () => {
    const { controller, reported } = setUp(() => Promise.reject(new SyntaxError("refused")));

    const response = await controller.handle(client("greet").request);

    expect([response.status, await response.json()]).toEqual([500, INTERNAL_PROBLEM]);
    expect(reported).toEqual([new Error("cannot answer")]);
  });

  test("an upgrade that the server cannot make, as the client left, or a request that is not a WebSocket: the request ends as the client closed it, and its connection takes no message", async () => {
    const { controller, sent } = setUp(() => Promise.resolve(1));
    const gone = client("greet", { refused: true });

    const response = await controller.handle(gone.request);
    gone.send('{"word":"hello"}');
    await flushPromises();

    expect([response.status, response.body]).toEqual([499, null]);
    expect(sent).toEqual([[new Ask("greet")]]);
  });

  describe("tells that it answered the request", () => {
    /** A controller that keeps the request of each socket, and writes the moment when CAITS knows that it answered. */
    function telling(handle: Handle) {
      const steps: string[] = [];
      const requests: Request[] = [];
      const setting = setUp(async (dto, rooms) => {
        const output = await handle(dto, rooms);
        steps.push("handled");
        return output;
      }, class extends TalkSocketController {
        protected override toDto(request: Request): Ask {
          requests.push(request);
          whenAnswered(request, () => { steps.push("answered"); });
          return super.toDto(request);
        }
      });
      return { ...setting, steps, requests };
    }

    test("once the socket is open: its connection stays in its rooms", async () => {
      const { controller, steps, rooms } = telling(() => Promise.resolve(1));
      const talking = client("greet");

      await controller.handle(talking.request);
      rooms.to("greet").emit("said", "Hello");

      expect(steps).toEqual(["handled", "answered"]);
      expect(talking.received).toEqual([count(1), said("Hello")]);
    });

    test("once it has the response to an error: its connection leaves the rooms that it joined, which keep nothing for it", async () => {
      const { controller, steps, rooms, requests } = telling(() => Promise.reject(new RangeError("refused")));
      const kept: string[] = [];

      expect((await controller.handle(client("greet").request)).status).toBe(403);
      rooms.to("greet").emit("said", "Hello");
      rooms.open(requests[0], { send: text => { kept.push(text); }, close: () => {} });

      expect(steps).toEqual(["answered"]);
      expect(kept).toEqual([]);
    });

    test("once it has the internal error of a response that it cannot build", async () => {
      const { controller, steps } = telling(() => Promise.reject(new SyntaxError("refused")));

      expect((await controller.handle(client("greet").request)).status).toBe(500);

      expect(steps).toEqual(["answered"]);
    });

    test("once the server refused the upgrade", async () => {
      const { controller, steps } = telling(() => Promise.resolve(1));

      expect((await controller.handle(client("greet", { refused: true }).request)).status).toBe(499);

      expect(steps).toEqual(["handled", "answered"]);
    });
  });

  test("joins and leaves rooms with the request of the socket, in any of its methods", async () => {
    const { controller, rooms, sent } = setUp(async dto => dto instanceof Tell ? (dto.word === "private" ? Promise.reject(new RangeError("not for you")) : "agreed") : 0, FollowSocketController);
    const following = client();
    await controller.handle(following.request);
    rooms.to("all").emit("said", "to all");

    following.send('{"join":"news"}');
    await flushPromises();
    rooms.to("news").emit("said", "to news");
    following.send('{"leave":"all"}');
    await flushPromises();
    rooms.to("all").emit("said", "to all, again");
    following.send('{"join":"private"}');
    await flushPromises();
    rooms.to("private").emit("said", "to private");
    rooms.to("errors").emit("said", "to errors");

    expect(following.received).toEqual([said("to all"), said("to news"), internal, said("to errors")]);
    expect(sent).toEqual([[new Ask("follow")], [new Tell("news")], [new Tell("")], [new Tell("private")]]);
  });

  test("each message of the client goes to the message bus as the DTO that toMessageDto gives; its answer is a message", async () => {
    const { controller, sent } = setUp(async dto => dto instanceof Tell ? (dto.word === "nothing" ? undefined : dto.word.length) : 0);
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('{"word":"hello"}');
    talking.send('{"word":"nothing"}');
    await flushPromises();

    expect(sent).toEqual([[new Ask("greet")], [new Tell("hello")], [new Tell("nothing")]]);
    expect(talking.received).toEqual([answered({ word: "hello" }, 5)]);
  });

  test("a message that toMessageDto refuses gets its problem, and the socket stays open", async () => {
    const { controller, sent, reported } = setUp(async dto => dto instanceof Tell ? dto.word : 0);
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send("not json");
    await flushPromises();
    expect(talking.received).toEqual([problemOf(400, "invalid-request-body", "Invalid request body", "The message is not JSON")]);
    talking.send("{}");
    await flushPromises();
    talking.send('{"word":"hi"}');
    await flushPromises();

    expect(talking.received).toEqual([
      problemOf(400, "invalid-request-body", "Invalid request body", "The message is not JSON"),
      problemOf(422, "invalid-request-body", "Invalid request body", "no word", { issues: [{ path: ["word"] }] }),
      answered({ word: "hi" }, "hi")
    ]);
    expect(sent).toEqual([[new Ask("greet")], [new Tell("hi")]]);
    expect([talking.closed, reported]).toEqual([[], []]);
  });

  test("a message whose handler fails gets the problem that toErrorResponse gives: the errors of the controller, and the others, reported", async () => {
    const { controller, reported } = setUp(async dto => {
      if (dto instanceof Tell) throw dto.word === "secret" ? new RangeError("not that one") : new Error("disk full");
      return 0;
    });
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('{"word":"secret"}');
    await flushPromises();
    expect(talking.received).toEqual([JSON.stringify({ event: "problem", data: { title: "not that one" } })]);
    talking.send('{"word":"hello"}');
    await flushPromises();

    expect(talking.received).toEqual([JSON.stringify({ event: "problem", data: { title: "not that one" } }), internal]);
    expect([talking.closed, reported]).toEqual([[], [new Error("disk full")]]);
  });

  test("the lines of the error responses of its context answer the errors that the controller does not answer, before and after the socket opens", async () => {
    class Unwelcome extends Error {}
    const { controller, reported } = setUp(async dto => {
      if (dto instanceof Ask && dto.question === "greet") return 0;
      throw dto instanceof Tell && dto.word === "secret" ? new RangeError("not that one") : new Unwelcome("go away");
    });
    giveAnswers(controller, [
      answer(Unwelcome, error => problem(403, "unwelcome", "Unwelcome", error.message)),
      answer(RangeError, () => problem(400, "out-of-range", "Out of range"))
    ]);

    const refused = await controller.handle(client("stranger").request);
    expect([refused.status, await refused.json()]).toEqual([403, { type: "urn:caits:problem:unwelcome", title: "Unwelcome", status: 403, detail: "go away" }]);

    const talking = client("greet");
    await controller.handle(talking.request);
    talking.send('{"word":"hello"}');
    await flushPromises();
    expect(talking.received).toEqual([problemOf(403, "unwelcome", "Unwelcome", "go away")]);
    talking.send('{"word":"secret"}');
    await flushPromises();

    expect(talking.received).toEqual([problemOf(403, "unwelcome", "Unwelcome", "go away"), JSON.stringify({ event: "problem", data: { title: "not that one" } })]);
    expect(reported).toEqual([]);
  });

  test("the error of a message gets the value of its JSON, and none for a message that is not JSON", async () => {
    const { controller } = setUp(async () => 0, class extends TalkSocketController {
      protected override toErrorMessage(_error: unknown, _request: Request, message?: unknown): Promise<SocketMessage> {
        return Promise.resolve({ event: "problem", data: { message: message ?? "none" } });
      }
    });
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send("{}");
    await flushPromises();
    talking.send("not json");
    await flushPromises();

    expect(talking.received).toEqual([JSON.stringify({ event: "problem", data: { message: {} } }), JSON.stringify({ event: "problem", data: { message: "none" } })]);
  });

  test("a socket takes no message by default: each one gets a problem", async () => {
    const { controller, sent } = setUp(async () => 0, PlainSocketController);
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('{"word":"hello"}');
    await flushPromises();

    expect(talking.received).toEqual([problemOf(422, "invalid-request-body", "Invalid request body", "This socket takes no message")]);
    expect(sent).toEqual([[new Ask("plain")]]);
  });

  test("by default, the answer of a message writes nothing", async () => {
    const { controller, sent } = setUp(async () => 1, class extends PlainSocketController {
      protected override toMessageDto(message: unknown): object { return new Tell(String(message)); }
    });
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('"hello"');
    await flushPromises();

    expect(sent).toEqual([[new Ask("plain")], [new Tell("hello")]]);
    expect(talking.received).toEqual([]);
  });

  test("an answer that it cannot write, or that JSON cannot write, is an error of its message", async () => {
    const { controller, reported } = setUp(async dto => dto instanceof Tell ? dto.word.length : 0, class extends TalkSocketController {
      protected override toAnswer(output: unknown): SocketMessage | undefined {
        if (output === 5) throw new Error("cannot answer");
        return { event: "answer", data: 1n };
      }
    });
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('{"word":"hello"}');
    await flushPromises();
    talking.send('{"word":"hi"}');
    await flushPromises();

    expect(talking.received).toEqual([internal, internal]);
    expect([talking.closed, reported]).toEqual([[], [new Error("cannot answer"), new TypeError("Do not know how to serialize a BigInt")]]);
  });

  test("a message whose error it cannot write closes the socket for an internal error, and reports both errors: the socket leaves its rooms, and takes no more message", async () => {
    const { controller, reported, rooms, sent } = setUp(async dto => {
      if (dto instanceof Tell) throw new Error("disk full");
      return 1;
    }, MuteErrorSocketController);
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('{"word":"hello"}');
    await flushPromises();
    rooms.to("greet").emit("said", "too late");
    talking.send('{"word":"again"}');
    await flushPromises();

    expect(talking.closed).toEqual([{ code: 1011, reason: "Internal error" }]);
    expect(talking.received).toEqual([count(1)]);
    expect(reported).toEqual([new Error("disk full"), new Error("cannot explain")]);
    expect(sent).toEqual([[new Ask("greet")], [new Tell("hello")]]);
  });

  test("an error message that JSON cannot write closes the socket for an internal error too, and reports both errors", async () => {
    const { controller, reported } = setUp(async dto => {
      if (dto instanceof Tell) throw new Error("disk full");
      return 1;
    }, class extends TalkSocketController {
      protected override toErrorMessage(): Promise<SocketMessage> {
        return Promise.resolve({ event: "problem", data: 1n });
      }
    });
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('{"word":"hello"}');
    await flushPromises();

    expect(talking.closed).toEqual([{ code: 1011, reason: "Internal error" }]);
    expect(talking.received).toEqual([count(1)]);
    expect(reported).toEqual([new Error("disk full"), new TypeError("Do not know how to serialize a BigInt")]);
  });

  test("a socket that closes leaves its rooms: nothing more is written, not the answer of a message whose handler still ran, and a message that comes after goes nowhere", async () => {
    let tell: (word: string) => void = () => {};
    const { controller, rooms, sent, reported } = setUp(async dto => dto instanceof Tell ? new Promise(resolve => { tell = resolve; }) : 1);
    const talking = client("greet");
    await controller.handle(talking.request);
    talking.send('{"word":"hello"}');
    await flushPromises();

    talking.leave();
    rooms.to("greet").emit("said", "after");
    tell("late");
    talking.send('{"word":"again"}');
    await flushPromises();

    expect(talking.received).toEqual([count(1)]);
    expect(sent).toEqual([[new Ask("greet")], [new Tell("hello")]]);
    expect([talking.closed, reported]).toEqual([[], []]);
  });

  describe("a socket that the rooms close", () => {
    test.for<[string, (rooms: Rooms, leaving: AbortController) => void]>([
      ["the backend stops", rooms => { rooms.end(); }],
      ["its request aborts, as its connection ends", (_rooms, leaving) => { leaving.abort(); }]
    ])("when %s, closes once, and ends at once, before its client answers the close: it gets no message of its rooms, no answer, and a message of its client reaches no handler", async ([, close]) => {
      let tell: (word: string) => void = () => {};
      const { controller, rooms, sent, reported } = setUp(async dto => dto instanceof Tell ? new Promise(resolve => { tell = resolve; }) : 1);
      const leaving = new AbortController();
      const talking = client("greet", { signal: leaving.signal });
      await controller.handle(talking.request);
      talking.send('{"word":"hello"}');
      await flushPromises();

      close(rooms, leaving);
      rooms.to("greet").emit("said", "after");
      tell("late");
      talking.send('{"word":"again"}');
      await flushPromises();
      leaving.abort();
      rooms.end();

      expect(talking.closed).toEqual([{ code: 1001, reason: "The server stops" }]);
      expect(talking.received).toEqual([count(1)]);
      expect(sent).toEqual([[new Ask("greet")], [new Tell("hello")]]);
      expect(reported).toEqual([]);
    });

    test.for<[string, (rooms: Rooms) => AbortSignal | undefined]>([
      ["once the backend stopped", rooms => { rooms.end(); return undefined; }],
      ["for a client that left already", () => AbortSignal.abort()]
    ])("when it opens %s, closes at once (1001): it got the message of its output, and takes no message", async ([, before]) => {
      const { controller, rooms, sent } = setUp(async () => 1);
      const late = client("greet", { signal: before(rooms) });

      await controller.handle(late.request);
      rooms.to("greet").emit("said", "after");
      late.send('{"word":"hello"}');
      await flushPromises();

      expect([late.received, late.closed]).toEqual([[count(1)], [{ code: 1001, reason: "The server stops" }]]);
      expect(sent).toEqual([[new Ask("greet")]]);
    });
  });

  test("a controller that answers an error itself can report it, as CAITS reports the errors that it does not know", async () => {
    class ReportingSocketController extends TalkSocketController {
      protected override toErrorResponse(error: unknown): Response {
        this.reportError(error);
        return new Response(null, { status: 502 });
      }
    }
    const { controller, reported } = setUp(() => Promise.reject(new Error("upstream")), ReportingSocketController);

    expect((await controller.handle(client("greet").request)).status).toBe(502);
    expect(reported).toEqual([new Error("upstream")]);
  });

  test("an error is reported to the console unless the controller is told where", async () => {
    const written: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((error: unknown) => { written.push(error); });
    try {
      const bus = new InProcessMessageBus();
      bus.subscribe(Ask, () => Promise.reject(new Error("lost")));
      const controller = new PlainSocketController(bus, new Rooms());
      expect((await controller.handle(client("greet").request)).status).toBe(500);
    } finally { spy.mockRestore(); }
    expect(written).toEqual([new Error("lost")]);
  });
});
