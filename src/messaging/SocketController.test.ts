import { getEventListeners } from "node:events";
import { describe, expect, test } from "vitest";
import { DomainEvent } from "../DomainEvent.js";
import type { ContextEvents } from "./ContextEvents.js";
import { InvalidInputError } from "./Controller.js";
import type { MessageBus } from "./MessageBus.js";
import type { Request } from "./Request.js";
import { SocketController, type SocketMessage } from "./SocketController.js";
import { offerUpgrade, type Connection } from "./upgrades.js";
import { flushPromises } from "../testing/shared/time.js";

class Ask { constructor(readonly question: string) {} }
class Tell { constructor(readonly word: string) {} }
class Said extends DomainEvent { constructor(readonly word: string) { super(); } }
class Thought extends DomainEvent { constructor(readonly idea: string) { super(); } }

/** Writes the words that the handlers of its connection say, then the number of words; each message of the client tells a word. */
class TalkSocketController extends SocketController<Ask, number> {
  protected override readonly pingMs: number = 50;
  protected override readonly maxSize: number = 1000;

  protected toDto(request: Request): Ask {
    const question = new URL(request.url).searchParams.get("q");
    if (question === null) throw new InvalidInputError("no question");
    if (question === "secret") throw new RangeError("not that one");
    return new Ask(question);
  }

  protected toMessage(event: DomainEvent): SocketMessage | undefined {
    if (event instanceof Thought && event.idea === "broken") throw new Error("cannot write");
    return event instanceof Said ? { event: "said", data: event.word } : undefined;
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
    if (error instanceof TypeError) throw new Error("cannot answer");
    return super.toErrorResponse(error, request);
  }
}

/** Writes the state of the context, then what happens in it, until its client leaves. */
class FeedSocketController extends TalkSocketController {
  protected override readonly follows = "context";
}

/** A socket of the context whose state, a number of words, holds the word said before it that names this number. */
class HoldingFeedSocketController extends FeedSocketController {
  protected override stateHolds(state: number, event: DomainEvent): boolean {
    if (event instanceof Thought) throw new Error("cannot tell");
    return event instanceof Said && event.word === `word ${state}`;
  }
}

/** A socket that cannot write an error. */
class MuteErrorSocketController extends TalkSocketController {
  protected override toErrorMessage(): Promise<SocketMessage> {
    return Promise.reject(new Error("cannot explain"));
  }
}

/** A socket with the defaults: it writes the words, nothing for the output, and takes no message. */
class PlainSocketController extends SocketController<Ask, number> {
  protected toDto(): Ask { return new Ask("plain"); }
  protected toMessage(event: DomainEvent): SocketMessage | undefined { return event instanceof Said ? { event: "said", data: event.word } : undefined; }
  protected toOutputMessage(): SocketMessage | undefined { return undefined; }
}

/** The events of the tests: the handlers and the test publish them, and the test ends them, as the backend stops. */
function hub(): ContextEvents & { publish(event: DomainEvent): void; listening(): number; end(): void } {
  const listeners = new Set<(event: DomainEvent) => void>();
  const ended = new AbortController();
  return {
    publish: event => { for (const listener of [...listeners]) listener(event); },
    listening: () => listeners.size,
    signal: ended.signal,
    end: () => { ended.abort(); },
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };
}

type Handle = (dto: object, events: ReturnType<typeof hub>) => Promise<unknown>;

/** A controller over a bus whose handlers the test writes, with the events of its connection and of its context. */
function setUp(handle: Handle, type: new (...args: ConstructorParameters<typeof PlainSocketController>) => SocketController<Ask, number> = TalkSocketController) {
  const request = hub();
  const context = hub();
  const sent: object[] = [];
  /** The signal that went with each DTO: its handler reads it. */
  const signals: (AbortSignal | undefined)[] = [];
  const reported: unknown[] = [];
  const bus: MessageBus = { send: (dto: object, sending) => {
    sent.push(dto);
    signals.push(sending?.signal);
    return handle(dto, type.prototype instanceof FeedSocketController || type === FeedSocketController ? context : request);
  } };
  return { request, context, sent, signals, reported, controller: new type(bus, request, context, error => reported.push(error)) };
}

/** The headers of a request that asks for a WebSocket, as a browser sends them. */
const HANDSHAKE = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" };

/**
 * A request that asks for a WebSocket, with the client that the upgrade gives: what it receives, how the server closed the socket, and
 * what it sends. An upgrade that the server cannot make gives no socket. The client takes its time to answer a close: the connection
 * ends when it leaves.
 */
function client(question?: string, { signal, refused = false, headers = {} }: { signal?: AbortSignal; refused?: boolean; headers?: Record<string, string> } = {}) {
  const request = new globalThis.Request(`http://localhost/talk${question === undefined ? "" : `?q=${question}`}`, { signal, headers: { ...HANDSHAKE, ...headers } });
  const state = {
    request,
    received: [] as string[],
    closed: undefined as { code: number; reason: string } | undefined,
    connection: undefined as Connection | undefined,
    send: (text: string) => { state.connection!.onMessage(text); },
    leave: () => { state.connection!.onClose(); }
  };
  offerUpgrade(request, {
    accept: connection => {
      state.connection = connection;
      return refused ? undefined : {
        send: text => { state.received.push(text); },
        close: (code, reason) => { state.closed = { code, reason }; }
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
const answer = (message: unknown, output: unknown) => JSON.stringify({ event: "answer", data: { message, output } });
const internal = JSON.stringify({ event: "problem", data: { type: "urn:caits:problem:internal-server-error", title: "Internal server error", status: 500 } });

describe("SocketController", () => {
  test("a request that asks for no WebSocket gets a 426, and sends nothing", async () => {
    const { controller, sent } = setUp(() => Promise.resolve(1));

    const response = await controller.handle(new globalThis.Request("http://localhost/talk?q=hello"));

    expect([response.status, response.headers.get("upgrade"), await response.json()]).toEqual([426, "websocket", {
      type: "urn:caits:problem:upgrade-required", title: "Upgrade required", status: 426, detail: "This address takes a WebSocket"
    }]);
    expect(sent).toEqual([]);
  });

  test("a request whose handshake is not that of a WebSocket gets a 400, before anything runs: Upgrade: websocket, Sec-WebSocket-Version: 13, a Sec-WebSocket-Key of 16 bytes", async () => {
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
    // The upgrade names the protocol in any case, among others.
    for (const upgrade of ["WebSocket", "foo, websocket", "websocket , foo"]) {
      const { controller } = setUp(() => Promise.resolve(1));
      expect((await controller.handle(client("greet", { headers: { upgrade } }).request)).status).toBe(200);
    }
  });

  test("a pingMs or a maxSize that is not a whole number above 0, up to 2^31 - 1, is refused with an internal error, before anything runs: the error says which", async () => {
    const cases: ["pingMs" | "maxSize", number, string][] = [
      ["pingMs", 0, "PingSocketController.pingMs is 0, but it is a whole number of milliseconds above 0, up to 2147483647"],
      ["pingMs", 1.5, "PingSocketController.pingMs is 1.5"],
      ["pingMs", 2 ** 31, "PingSocketController.pingMs is 2147483648"],
      ["maxSize", -1, "SizeSocketController.maxSize is -1, but it is a whole number of bytes above 0, up to 2147483647"],
      ["maxSize", Number.NaN, "SizeSocketController.maxSize is NaN"]
    ];
    for (const [name, value, message] of cases) {
      const type = name === "pingMs"
        ? class PingSocketController extends PlainSocketController { protected override readonly pingMs = value; }
        : class SizeSocketController extends PlainSocketController { protected override readonly maxSize = value; };
      const { controller, sent, reported } = setUp(() => Promise.resolve(1), type);
      const talking = client("greet");

      expect((await controller.handle(talking.request)).status).toBe(500);
      expect([sent, talking.connection]).toEqual([[], undefined]);
      expect(String(reported[0])).toContain(message);
    }
    const largest = class LargestSocketController extends PlainSocketController {
      protected override readonly pingMs = 2 ** 31 - 1;
      protected override readonly maxSize = 2 ** 31 - 1;
    };
    expect((await setUp(() => Promise.resolve(1), largest).controller.handle(client("greet").request)).status).toBe(200);
  });

  test("opens the socket at the first event that it writes, then writes the events of its connection as they come, and the output: the socket stays open", async () => {
    const { controller, sent, request } = setUp(async (_dto, events) => {
      events.publish(new Thought("ignored"));
      events.publish(new Said("Hello"));
      await flushPromises();
      events.publish(new Said("world"));
      return 2;
    });
    const talking = client("greet");

    const response = await controller.handle(talking.request);

    expect([response.status, talking.received]).toEqual([200, [said("Hello")]]);
    expect(talking.connection).toMatchObject({ pingMs: 50, maxSize: 1000 });
    await expect.poll(() => talking.received).toEqual([said("Hello"), said("world"), count(2)]);
    expect(sent).toEqual([new Ask("greet")]);
    expect(talking.closed).toBeUndefined();
    expect(request.listening()).toBe(1);
  });

  test("by default, the server pings the client every 30 s, and takes messages of 1 MB at most", async () => {
    const { controller } = setUp(() => Promise.resolve(0), PlainSocketController);
    const talking = client("greet");

    await controller.handle(talking.request);

    expect(talking.connection).toMatchObject({ pingMs: 30_000, maxSize: 1024 * 1024 });
  });

  test("an output opens the socket too; an output with no text writes nothing", async () => {
    const { controller } = setUp(() => Promise.resolve(0));
    const talking = client("greet");

    expect((await controller.handle(talking.request)).status).toBe(200);
    expect(talking.connection).toBeDefined();
    expect(talking.received).toEqual([]);
  });

  test("an error before the socket opens is a response, as a Controller gives it: the request of a client that may not open a socket is refused", async () => {
    const { controller, reported, request } = setUp(() => Promise.reject(new RangeError("refused")));
    const refused = client("greet");
    const response = await controller.handle(refused.request);
    expect([response.status, await response.json()]).toEqual([403, { title: "refused" }]);
    expect(refused.connection).toBeUndefined();
    expect(request.listening()).toBe(0);

    const failing = setUp(() => Promise.reject(new Error("disk full")));
    const failed = await failing.controller.handle(client("greet").request);
    expect([failed.status, await failed.json()]).toEqual([500, { type: "urn:caits:problem:internal-server-error", title: "Internal server error", status: 500 }]);
    expect(failing.reported).toEqual([new Error("disk full")]);
    expect(reported).toEqual([]);
  });

  test("an event that it does not write decides nothing: an error after it is still a response", async () => {
    const { controller } = setUp((_dto, events) => {
      events.publish(new Thought("for another context"));
      return Promise.reject(new RangeError("refused"));
    });
    const refused = client("greet");

    expect((await controller.handle(refused.request)).status).toBe(403);
    expect(refused.connection).toBeUndefined();
  });

  test("a request that toDto refuses is a response, and sends nothing", async () => {
    const { controller, sent } = setUp(() => Promise.resolve(1));

    expect((await controller.handle(client().request)).status).toBe(422);
    expect((await controller.handle(client("secret").request)).status).toBe(403);
    expect(sent).toEqual([]);
  });

  test("a response to an error that fails too is the answer of a Controller", async () => {
    const { controller, reported } = setUp(() => Promise.reject(new TypeError("refused")));

    const response = await controller.handle(client("greet").request);

    expect(response.status).toBe(500);
    expect(reported).toEqual([new Error("cannot answer")]);
  });

  test("an event that it cannot write before the socket opens is a response; the signal of the DTO aborts: the handler stops", async () => {
    const { controller, reported, signals, request } = setUp((_dto, events) => {
      events.publish(new Thought("broken"));
      events.publish(new Said("never"));
      return new Promise(() => {});
    });
    const refused = client("greet");

    const response = await controller.handle(refused.request);

    expect([response.status, refused.connection]).toEqual([500, undefined]);
    expect(reported).toEqual([new Error("cannot write")]);
    expect(signals.map(signal => signal?.aborted)).toEqual([true]);
    expect(request.listening()).toBe(0);
  });

  test("a client that leaves before the socket opens: 499, and its handler sees it leave", async () => {
    const { controller, signals, request } = setUp(() => new Promise(() => {}));
    const leaving = new AbortController();
    const talking = client("greet", { signal: leaving.signal });

    const answering = controller.handle(talking.request);
    await flushPromises();
    leaving.abort();

    expect((await answering).status).toBe(499);
    expect(signals.map(signal => signal?.aborted)).toEqual([true]);
    expect(request.listening()).toBe(0);
    expect(talking.connection).toBeUndefined();

    const gone = new AbortController();
    gone.abort();
    expect((await setUp(() => new Promise(() => {})).controller.handle(client("greet", { signal: gone.signal }).request)).status).toBe(499);
  });

  test("an upgrade that the server cannot make, as the client left, or a request that is not a WebSocket: 499, and the handlers stop", async () => {
    const { controller, signals, request } = setUp(async (_dto, events) => {
      events.publish(new Said("Hello"));
      return new Promise(() => {});
    });

    expect((await controller.handle(client("greet", { refused: true }).request)).status).toBe(499);
    expect(signals.map(signal => signal?.aborted)).toEqual([true]);
    expect(request.listening()).toBe(0);
  });

  test("a socket of the context writes the state first, then the events of every request of its context", async () => {
    const { controller, context } = setUp(async () => 3, FeedSocketController);
    const following = client("follow");

    await controller.handle(following.request);
    context.publish(new Said("later"));
    context.publish(new Thought("ignored"));

    expect(following.received).toEqual([count(3), said("later")]);
    expect(context.listening()).toBe(1);
  });

  test("a socket of the context waits for its state: an event before an error decides nothing, and the error is a response", async () => {
    const { controller, context } = setUp((_dto, events) => {
      events.publish(new Said("Hello"));
      return Promise.reject(new RangeError("refused"));
    }, FeedSocketController);
    const refused = client("follow");

    expect((await controller.handle(refused.request)).status).toBe(403);
    expect(refused.connection).toBeUndefined();
    expect(context.listening()).toBe(0);
  });

  test("an event that came while the handler read the state is written after it, unless the state holds it; each event after the state is written", async () => {
    const { controller, context } = setUp(async (_dto, events) => {
      events.publish(new Said("word 2"));
      events.publish(new Said("word 3"));
      return 2;
    }, HoldingFeedSocketController);
    const following = client("follow");

    await controller.handle(following.request);
    context.publish(new Said("word 2"));

    expect(following.received).toEqual([count(2), said("word 3"), said("word 2")]);
  });

  test("by default, a state holds no event: each event that came before it is written after it", async () => {
    const { controller } = setUp(async (_dto, events) => {
      events.publish(new Said("word 2"));
      return 2;
    }, FeedSocketController);
    const following = client("follow");

    await controller.handle(following.request);

    expect(following.received).toEqual([count(2), said("word 2")]);
  });

  test("each message of the client goes to the message bus, as the DTO that toMessageDto gives, with the signal of the connection; its answer is a message", async () => {
    const { controller, sent, signals } = setUp(async dto => dto instanceof Tell ? (dto.word === "nothing" ? undefined : dto.word.length) : 0);
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('{"word":"hello"}');
    talking.send('{"word":"nothing"}');

    await expect.poll(() => sent).toEqual([new Ask("greet"), new Tell("hello"), new Tell("nothing")]);
    await expect.poll(() => talking.received).toEqual([answer({ word: "hello" }, 5)]);
    expect(signals[1]).toBe(signals[0]);
    expect(signals[2]).toBe(signals[0]);
  });

  test("a message that toMessageDto refuses gets its problem, and the socket stays open", async () => {
    const { controller, sent, reported } = setUp(async dto => dto instanceof Tell ? dto.word : 0);
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send("not json");
    await expect.poll(() => talking.received).toEqual([problemOf(400, "invalid-request-body", "Invalid request body", "The message is not JSON")]);
    talking.send("{}");
    await expect.poll(() => talking.received).toHaveLength(2);
    talking.send('{"word":"hi"}');

    await expect.poll(() => talking.received).toEqual([
      problemOf(400, "invalid-request-body", "Invalid request body", "The message is not JSON"),
      problemOf(422, "invalid-request-body", "Invalid request body", "no word", { issues: [{ path: ["word"] }] }),
      answer({ word: "hi" }, "hi")
    ]);
    expect(sent).toEqual([new Ask("greet"), new Tell("hi")]);
    expect([talking.closed, reported]).toEqual([undefined, []]);
  });

  test("a message whose handler fails gets the problem that toErrorResponse gives: the errors of the controller, and the others, reported", async () => {
    const { controller, reported } = setUp(async dto => {
      if (dto instanceof Tell) throw dto.word === "secret" ? new RangeError("not that one") : new Error("disk full");
      return 0;
    });
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('{"word":"secret"}');
    await expect.poll(() => talking.received).toEqual([JSON.stringify({ event: "problem", data: { title: "not that one" } })]);
    talking.send('{"word":"hello"}');

    await expect.poll(() => talking.received).toEqual([JSON.stringify({ event: "problem", data: { title: "not that one" } }), internal]);
    expect([talking.closed, reported]).toEqual([undefined, [new Error("disk full")]]);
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
    await expect.poll(() => talking.received).toHaveLength(1);
    talking.send("not json");

    await expect.poll(() => talking.received).toEqual([JSON.stringify({ event: "problem", data: { message: {} } }), JSON.stringify({ event: "problem", data: { message: "none" } })]);
  });

  test("a socket takes no message by default: each one gets a problem", async () => {
    const { controller, sent } = setUp(async () => 0, PlainSocketController);
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('{"word":"hello"}');

    await expect.poll(() => talking.received).toEqual([problemOf(422, "invalid-request-body", "Invalid request body", "This socket takes no message")]);
    expect(sent).toEqual([new Ask("plain")]);
  });

  test("by default, the answer of a message writes nothing", async () => {
    const { controller, sent } = setUp(async () => 1, class extends PlainSocketController {
      protected override toMessageDto(message: unknown): object { return new Tell(String(message)); }
    });
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('"hello"');

    await expect.poll(() => sent).toEqual([new Ask("plain"), new Tell("hello")]);
    await flushPromises();
    expect(talking.received).toEqual([]);
  });

  test("an answer that it cannot write is an error of its message", async () => {
    const { controller, reported } = setUp(async dto => dto instanceof Tell ? -1 : 0, class extends TalkSocketController {
      protected override toAnswer(): SocketMessage | undefined { throw new Error("cannot answer"); }
    });
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('{"word":"hello"}');

    await expect.poll(() => talking.received).toEqual([internal]);
    expect(reported).toEqual([new Error("cannot answer")]);
  });

  test("a message whose error it cannot write closes the socket (1011), and reports both errors: the handlers stop", async () => {
    const { controller, reported, signals } = setUp(async (dto, events) => {
      if (dto instanceof Tell) throw new Error("disk full");
      events.publish(new Said("Hello"));
      return new Promise(() => {});
    }, MuteErrorSocketController);
    const talking = client("greet");
    await controller.handle(talking.request);

    talking.send('{"word":"hello"}');

    await expect.poll(() => talking.closed).toEqual({ code: 1011, reason: "Internal error" });
    expect(talking.received).toEqual([said("Hello")]);
    expect(reported).toEqual([new Error("disk full"), new Error("cannot explain")]);
    expect(signals.map(signal => signal?.aborted)).toEqual([true, true]);
  });

  test("once the socket opened, an error of the opening goes in the socket, which closes (1011); the error is reported", async () => {
    const { controller, reported, request } = setUp(async (_dto, events) => {
      events.publish(new Said("Hello"));
      await flushPromises();
      throw new Error("model crashed");
    });
    const talking = client("greet");
    await controller.handle(talking.request);

    await expect.poll(() => talking.closed).toEqual({ code: 1011, reason: "Internal error" });
    expect(talking.received).toEqual([said("Hello"), internal]);
    expect(reported).toEqual([new Error("model crashed")]);
    expect(request.listening()).toBe(0);
  });

  test("an event or an output that it cannot write once the socket opened is an error in the socket, which closes; the handlers stop", async () => {
    const breaking = setUp(async (_dto, events) => {
      events.publish(new Said("Hello"));
      await flushPromises();
      events.publish(new Thought("broken"));
      events.publish(new Said("never"));
      return new Promise(() => {});
    });
    const talking = client("greet");
    await breaking.controller.handle(talking.request);
    await expect.poll(() => talking.closed).toEqual({ code: 1011, reason: "Internal error" });
    expect(talking.received).toEqual([said("Hello"), internal]);
    expect(breaking.reported).toEqual([new Error("cannot write")]);
    expect(breaking.signals.map(signal => signal?.aborted)).toEqual([true]);

    const counting = setUp(async (_dto, events) => {
      events.publish(new Said("Hello"));
      await flushPromises();
      return -1;
    });
    const counted = client("greet");
    await counting.controller.handle(counted.request);
    await expect.poll(() => counted.closed).toEqual({ code: 1011, reason: "Internal error" });
    expect(counting.reported).toEqual([new Error("cannot count")]);
  });

  test("a state that cannot tell whether it holds an event is an error in the socket, which closes", async () => {
    const { controller, reported } = setUp(async (_dto, events) => {
      events.publish(new Thought("early"));
      return 2;
    }, HoldingFeedSocketController);
    const following = client("follow");

    await controller.handle(following.request);

    await expect.poll(() => following.closed).toEqual({ code: 1011, reason: "Internal error" });
    expect(following.received).toEqual([count(2), internal]);
    expect(reported).toEqual([new Error("cannot tell")]);
  });

  test("an error that it cannot write in the socket is reported with the error of toErrorMessage; the socket closes", async () => {
    const { controller, reported } = setUp(async (_dto, events) => {
      events.publish(new Said("Hello"));
      await flushPromises();
      throw new Error("model crashed");
    }, MuteErrorSocketController);
    const talking = client("greet");
    await controller.handle(talking.request);

    await expect.poll(() => talking.closed).toEqual({ code: 1011, reason: "Internal error" });
    expect(talking.received).toEqual([said("Hello")]);
    expect(reported).toEqual([new Error("model crashed"), new Error("cannot explain")]);
  });

  test("a client that closes the socket aborts the signal of each DTO of its connection; nothing more is written, and it listens no more", async () => {
    let answer: (word: string) => void = () => {};
    const { controller, signals, request, context } = setUp(async (dto, events) => {
      if (dto instanceof Tell) return new Promise(resolve => { answer = resolve; });
      events.publish(new Said("Hello"));
      await flushPromises();
      throw new Error("model crashed");
    });
    const talking = client("greet");
    await controller.handle(talking.request);
    talking.send('{"word":"hello"}');
    await expect.poll(() => signals).toHaveLength(2);

    talking.leave();
    request.publish(new Said("after"));
    answer("late");
    await flushPromises();
    await flushPromises();

    expect(signals.map(signal => signal?.aborted)).toEqual([true, true]);
    expect(talking.received).toEqual([said("Hello")]);
    expect([talking.closed, request.listening()]).toEqual([undefined, 0]);
    // It no longer waits for the backend to stop.
    expect(getEventListeners(context.signal, "abort")).toEqual([]);
  });

  test("the socket closes when the backend stops (1001), and at once when it opens after", async () => {
    const { controller, context, signals, sent } = setUp(async () => 1, FeedSocketController);
    const following = client("follow");
    await controller.handle(following.request);

    context.end();

    // The handlers stop at once, before the client answers the close.
    expect(following.closed).toEqual({ code: 1001, reason: "The server stops" });
    expect(signals.map(signal => signal?.aborted)).toEqual([true]);
    expect(context.listening()).toBe(0);
    context.publish(new Said("too late"));
    expect(following.received).toEqual([count(1)]);

    // A message that comes while the close ends goes nowhere.
    following.send('{"word":"late"}');
    await flushPromises();
    expect(sent).toEqual([new Ask("follow")]);

    const late = client("follow");
    await controller.handle(late.request);
    expect([late.received, late.closed]).toEqual([[count(1)], { code: 1001, reason: "The server stops" }]);
  });

  test("a socket of the connection closes too when the backend stops", async () => {
    const { controller, context } = setUp(async () => 1);
    const talking = client("greet");
    await controller.handle(talking.request);

    context.end();

    expect(talking.closed).toEqual({ code: 1001, reason: "The server stops" });
  });
});
