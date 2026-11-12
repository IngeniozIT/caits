import { describe, expect, test } from "vitest";
import { DomainEvent } from "../../DomainEvent.js";
import type { ContextEvents } from "../../messaging/ContextEvents.js";
import type { MessageBus } from "../../messaging/MessageBus.js";
import type { ReportError } from "../../messaging/ReportError.js";
import { SocketController, type SocketMessage } from "../../messaging/SocketController.js";
import type { ServerSentEvent } from "../../messaging/sse.js";
import { StreamController } from "../../messaging/StreamController.js";
import { TimerController } from "../../messaging/TimerController.js";
import { type Socket, upgradeOf } from "../../messaging/upgrades.js";
import { FakeMessageBus } from "../shared/FakeMessageBus.js";
import { flushPromises } from "../shared/time.js";
import { presentationScenario } from "./presentationScenario.js";

class Ask { constructor(readonly question: string) {} }
class Said extends DomainEvent { constructor(readonly word: string) { super(); } }

/** Writes the output of its opening, and the words said; each message of the client asks a question too. */
class AskSocketController extends SocketController<Ask, string> {
  protected toDto(): Ask { return new Ask("hello"); }
  protected toMessage(event: DomainEvent): SocketMessage | undefined { return event instanceof Said ? { event: "said", data: event.word } : undefined; }
  protected toOutputMessage(output: string): SocketMessage {
    if (output === "unwritable") throw new Error("cannot write");
    return { event: "answer", data: output };
  }
  protected override toMessageDto(message: unknown): object { return new Ask((message as { question: string }).question); }
  protected override toAnswer(output: unknown): SocketMessage { return { event: "answer", data: output }; }
}

/** Streams the words said, with their id, then the output of its handler. */
class AskStreamController extends StreamController<Ask, string> {
  protected toDto(): Ask { return new Ask("hello"); }
  protected toChunk(event: DomainEvent): ServerSentEvent | undefined { return event instanceof Said ? { event: "said", id: event.word, data: { word: event.word } } : undefined; }
  protected toOutputChunk(output: string): ServerSentEvent { return { event: "end", data: output }; }
}

/** Streams the state of the context, then the words said in it, until its client leaves. */
class FollowStreamController extends AskStreamController {
  protected override readonly follows = "context";
}

type Controller = { handle(request: Request): Promise<Response> };

/** A presentation application whose only route is the controller, over a FakeMessageBus, as startPresentationApplication gives it. */
function application(build: (bus: MessageBus, events: ContextEvents, report: ReportError) => Controller = (bus, events, report) => new AskSocketController(bus, events, events, report)) {
  const listeners = new Set<(event: DomainEvent) => void>();
  const events: ContextEvents = {
    subscribe: listener => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    signal: new AbortController().signal
  };
  const messageBus = new FakeMessageBus(event => { for (const listener of [...listeners]) listener(event); });
  const reportedErrors: unknown[] = [];
  const controller = build(messageBus, events, error => { reportedErrors.push(error); });
  return { messageBus, reportedErrors, tick: () => Promise.resolve(0), fetch: (request: Request) => controller.handle(request) };
}

/** A route that answers each request with what `answer` gives: a controller that the test writes by hand. */
const route = (answer: (request: Request, bus: MessageBus) => Response | Promise<Response>) =>
  application(bus => ({ handle: async request => answer(request, bus) }));

/**
 * A route that accepts the socket of each request, then runs `open` with it, and with what the connection hears: a socket that the test
 * writes by hand. It answers 200 once the socket opens.
 */
const socketRoute = (open: (socket: Socket, heard: { closed: boolean }, bus: MessageBus, request: Request) => void) => route((request, bus) => {
  const heard = { closed: false };
  const socket = upgradeOf(request)?.accept({ pingMs: 30_000, maxSize: 65_536, onMessage: () => undefined, onClose: () => { heard.closed = true; } });
  if (socket) open(socket, heard, bus, request);
  return new Response(null, { status: socket ? 200 : 400 });
});

/** Writes a tick every two turns, `{ event: "tick", data: n }`, until the client leaves, or until the tick `last`, which closes the socket. */
function ticks(socket: Socket, heard: { closed: boolean }, last = Infinity): void {
  void (async () => {
    for (let tick = 1; !heard.closed; tick++) {
      await flushPromises();
      await flushPromises();
      socket.send(JSON.stringify({ event: "tick", data: tick }));
      if (tick === last) socket.close(1000, "done");
    }
  })();
}

const tick = (data: number) => ({ event: "tick", data });

const internal = { event: "problem", data: { type: "urn:caits:problem:internal-server-error", title: "Internal server error", status: 500 } };
const answer = (data: string) => ({ event: "answer", data });

describe("the presentation test of a socket controller", () => {
  test("opens the socket with the handshake of a browser, sends the messages of the client, and reads what the socket writes", async () => {
    const app = application();
    await presentationScenario(app)
      .givenTheSocket("/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationPublishes(new Said("first"))
      .givenTheApplicationReplies("hi")
      .givenTheClientSends({ question: "again" })
      .expectItToSend(new Ask("again"))
      .givenTheApplicationReplies("hi again")
      .expectTheSocketToReceive({ event: "said", data: "first" }, answer("hi"), answer("hi again"));
  });

  test("a message of the client given as a string is its text as it is, and a message expected as a string the text that the socket wrote", async () => {
    await presentationScenario(application())
      .givenTheSocket("/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationReplies("hi")
      .givenTheClientSends("not json")
      .expectTheSocketToReceive('{"event":"answer","data":"hi"}', {
        event: "problem",
        data: { type: "urn:caits:problem:invalid-request-body", title: "Invalid request body", status: 400, detail: "The message is not JSON" }
      });
  });

  test("a message that the socket wrote, other than the test expects, fails it", async () => {
    const scenario = presentationScenario(application()).givenTheSocket("/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("hi");
    await expect(scenario.expectTheSocketToReceive(answer("hello"))).rejects.toThrow("expected");
  });

  test("a socket that the server keeps open passes only when the controller reported no error", async () => {
    const app = application();
    const scenario = presentationScenario(app)
      .givenTheSocket("/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationReplies("hi")
      .givenTheClientSends({ question: "broken" })
      .expectItToSend(new Ask("broken"))
      .givenTheApplicationFails(new Error("boom"));

    await expect(scenario.expectTheSocketToReceive(answer("hi"), internal)).rejects.toThrow("the errors that the controller reported");
    expect(app.reportedErrors).toEqual([new Error("boom")]);
  });

  test("a socket whose controller reports the errors that the test expects passes: a failure that it did not expect, or one that does not come, fails", async () => {
    const failing = () => presentationScenario(application())
      .givenTheSocket("/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationReplies("hi")
      .givenTheClientSends({ question: "broken" })
      .expectItToSend(new Ask("broken"))
      .givenTheApplicationFails(new Error("boom"));
    await failing().expectItToReport(new Error("boom")).expectTheSocketToReceive(answer("hi"), internal);
    await expect(failing().expectItToReport(new Error("other")).expectTheSocketToReceive(answer("hi"), internal)).rejects.toThrow("the errors that the controller reported");
    const quiet = presentationScenario(application()).givenTheSocket("/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("hi");
    await expect(quiet.expectItToReport(new Error("boom")).expectTheSocketToReceive(answer("hi"))).rejects.toThrow("the errors that the controller reported");
  });

  test("a socket that the server closes: the messages that it wrote, then the code of the close; the signal of each DTO aborted", async () => {
    const app = application();
    await presentationScenario(app)
      .givenTheSocket("/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationReplies("unwritable")
      .expectTheSocketToClose(1011, internal);
    expect(app.reportedErrors).toEqual([new Error("cannot write")]);
  });

  test("a socket that the server does not close fails a test that expects the close, as a close fails a test that expects none", async () => {
    const open = presentationScenario(application()).givenTheSocket("/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("hi");
    await expect(open.expectTheSocketToClose(1011, answer("hi"))).rejects.toThrow("the code of the close");
    const closed = presentationScenario(application()).givenTheSocket("/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("unwritable");
    await expect(closed.expectTheSocketToReceive(internal)).rejects.toThrow("the server closed the socket");
  });

  test("a socket that closes after other messages than the test expects fails it", async () => {
    const closed = presentationScenario(application()).givenTheSocket("/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("unwritable");
    await expect(closed.expectTheSocketToClose(1011, answer("unwritable"))).rejects.toThrow("expected");
  });

  test("a socket that the controller refuses tells its response", async () => {
    const scenario = presentationScenario(application()).givenTheSocket("/ask", { "sec-websocket-version": "8" });
    await expect(scenario.expectTheSocketToClose(1011)).rejects.toThrow("The socket did not open: the controller answered 400");
  });
});

describe("the socket of a presentation test", () => {
  test("asks for the socket as a browser does: the headers of its handshake, then those of the test", async () => {
    let headers: Record<string, string> = {};
    const app = socketRoute((socket, _heard, _bus, request) => {
      headers = Object.fromEntries(request.headers);
      socket.close(1000, "done");
    });
    await presentationScenario(app).givenTheSocket("/ask", { cookie: "session=s1" }).expectTheSocketToClose(1000);

    expect(headers).toEqual({ connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", cookie: "session=s1" });
  });

  test("reads as many messages as the test expects, however many turns they take: a socket that writes on, as a feed, passes with its first ones", async () => {
    await presentationScenario(socketRoute((socket, heard) => { ticks(socket, heard); })).givenTheSocket("/ticks").expectTheSocketToReceive(tick(1), tick(2));
  });

  test("lets the socket run until it closes, however many turns that takes", async () => {
    await presentationScenario(socketRoute((socket, heard) => { ticks(socket, heard, 2); })).givenTheSocket("/ticks").expectTheSocketToClose(1000, tick(1), tick(2));
  });

  test("a socket that the server closed sends nothing more, as a socket of the server", async () => {
    const app = socketRoute(socket => {
      socket.close(1000, "done");
      socket.send(JSON.stringify(tick(1)));
    });
    await presentationScenario(app).givenTheSocket("/ticks").expectTheSocketToClose(1000);
  });

  test("checks, once the client left, that the application sent what the test expects", async () => {
    const scenario = presentationScenario(socketRoute(() => undefined)).givenTheSocket("/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("hi");
    await expect(scenario.expectTheSocketToReceive()).rejects.toThrow('messages the application was expected to send: [{"question":"hello"}]');
  });

  test("checks, once the client left, that the signal of each DTO aborted: a handler sees its client leave", async () => {
    const app = socketRoute((_socket, _heard, bus) => { bus.send(new Ask("hello"), { signal: new AbortController().signal }).catch(() => undefined); });
    const scenario = presentationScenario(app).givenTheSocket("/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("hi");
    await expect(scenario.expectTheSocketToReceive()).rejects.toThrow('the signal that went with Ask {"question":"hello"} did not abort when the client left');
  });

  test("a step of the socket needs the socket first", async () => {
    const scenario = () => presentationScenario(application()).givenTheRequest("GET", "/ask");
    expect(() => scenario().givenTheClientSends("hi")).toThrow("PresentationScenario: call givenTheSocket(...) before givenTheClientSends(...).");
    await expect(scenario().expectTheSocketToReceive()).rejects.toThrow("PresentationScenario: call givenTheSocket(...) before expectTheSocketToReceive(...).");
    await expect(scenario().expectTheSocketToClose(1000)).rejects.toThrow("PresentationScenario: call givenTheSocket(...) before expectTheSocketToClose(...).");
  });
});

describe("the presentation test of a stream controller", () => {
  const streaming = () => application((bus, events, report) => new AskStreamController(bus, events, events, report));

  test("reads the events of the whole stream, as a browser reads them: their name, their id, and the value of the JSON of their data", async () => {
    await presentationScenario(streaming())
      .givenTheRequest("GET", "/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationPublishes(new Said("first"), new Said("second"))
      .givenTheApplicationReplies("hi")
      .expectTheStreamToBe(200, [{ event: "said", id: "first", data: { word: "first" } }, { event: "said", id: "second", data: { word: "second" } }, { event: "end", data: "hi" }]);
  });

  test("a stream given as a string is its text as it is", async () => {
    await presentationScenario(streaming())
      .givenTheRequest("GET", "/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationReplies("hi")
      .expectTheStreamToBe(200, 'event: end\ndata: "hi"\n\n', { "content-type": "text/event-stream; charset=utf-8" });
  });

  test("an event other than the test expects fails it", async () => {
    const scenario = presentationScenario(streaming()).givenTheRequest("GET", "/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("hi");
    await expect(scenario.expectTheStreamToBe(200, [{ event: "end", data: "hello" }])).rejects.toThrow("expected");
  });

  test("reads the start of a feed, as many events as the test expects, then the client leaves: the signal of the DTO aborts", async () => {
    const app = application((bus, events, report) => new FollowStreamController(bus, events, events, report));
    await presentationScenario(app)
      .givenTheRequest("GET", "/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationPublishes(new Said("later"))
      .givenTheApplicationReplies("state")
      .expectTheStreamToStartWith(200, [{ event: "end", data: "state" }, { event: "said", id: "later", data: { word: "later" } }]);
  });

  test("the start of a stream given as a string is its text as it is; a start other than the test expects fails it", async () => {
    const start = () => presentationScenario(streaming()).givenTheRequest("GET", "/ask").expectItToSend(new Ask("hello")).givenTheApplicationPublishes(new Said("first")).givenTheApplicationReplies("hi");
    await start().expectTheStreamToStartWith(200, "event: said\nid: first\n");
    await expect(start().expectTheStreamToStartWith(200, [{ event: "said", id: "first", data: { word: "other" } }])).rejects.toThrow("expected");
  });

  test("a stream that ends before the events that the test expects fails it", async () => {
    const scenario = presentationScenario(streaming()).givenTheRequest("GET", "/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("hi");
    await expect(scenario.expectTheStreamToStartWith(200, [{ event: "end", data: "hi" }, { event: "end", data: "more" }])).rejects.toThrow("expected");
  });

  test("the start of a feed given as a string reads as much text as the string, then the client leaves", async () => {
    const app = application((bus, events, report) => new FollowStreamController(bus, events, events, report));
    await presentationScenario(app).givenTheRequest("GET", "/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("state")
      .expectTheStreamToStartWith(200, 'event: end\ndata: "state"\n\n');
  });
});

describe("the events of a stream, as a browser reads them", () => {
  /** A route whose stream writes these chunks, each one the bytes of a text or bytes as they are: a stream that no controller writes. */
  const written = (...chunks: (string | number[])[]) => application(() => ({
    handle: () => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
      start(stream) {
        for (const chunk of chunks) stream.enqueue(typeof chunk === "string" ? new TextEncoder().encode(chunk) : new Uint8Array(chunk));
        stream.close();
      }
    })))
  }));

  test("a comment, a field that the test does not read, an event without data and the text after the last blank line count for nothing", async () => {
    const text = ": keep-alive\n\nevent: said\n: a comment\nid: 7\nretry: 10\ndata: {\"word\":\"one\"}\n\nevent: ping\n\ndata: cut";
    await presentationScenario(written(text)).givenTheRequest("GET", "/ask").expectTheStreamToBe(200, [{ event: "said", id: "7", data: { word: "one" } }]);
  });

  test("a value follows its colon and one space, or none; the lines of data join with a line break; a line ends as a browser ends it", async () => {
    const text = "data:two words\ndata:  and a space\n\ndata\n\nid: 8\r\ndata: 5\r\n\r\ndata: 6\r\r";
    await presentationScenario(written(text)).givenTheRequest("GET", "/ask")
      .expectTheStreamToBe(200, [{ data: "two words\n and a space" }, { data: "" }, { id: "8", data: 5 }, { data: 6 }]);
  });

  test("the start of a stream reads a character that two chunks cut", async () => {
    const [first = 0, second = 0] = new TextEncoder().encode("é");
    await presentationScenario(written('data: "caf', [first], [second, ...new TextEncoder().encode('"\n\n')])).givenTheRequest("GET", "/ask")
      .expectTheStreamToStartWith(200, [{ data: "café" }]);
  });

  test("the start of a stream leaves out the events after those that the test expects, which came in the same chunk", async () => {
    await presentationScenario(written("data: 1\n\ndata: 2\n\n")).givenTheRequest("GET", "/ask").expectTheStreamToStartWith(200, [{ data: 1 }]);
  });
});

describe("the stream of a presentation test", () => {
  const encoder = new TextEncoder();
  /** A stream that writes this text, then stays open, as a feed: its route sends the DTO with the signal of the request. */
  const feed = (signal: (request: Request) => AbortSignal = request => request.signal) => route((request, bus) => {
    // The test checks what the bus got: a send that fails is no error of the route.
    bus.send(new Ask("feed"), { signal: signal(request) }).catch(() => undefined);
    return new Response(new ReadableStream<Uint8Array>({ start(stream) { stream.enqueue(encoder.encode("data: 1\n\n")); } }));
  });

  test("the client leaves once it read the start of the stream: the request aborts, and so does the signal that went with each DTO", async () => {
    await presentationScenario(feed()).givenTheRequest("GET", "/feed").expectItToSend(new Ask("feed")).givenTheApplicationKeepsRunning()
      .expectTheStreamToStartWith(200, [{ data: 1 }]);
  });

  test("a DTO whose signal does not abort when the client leaves fails the test of the start of a stream: its handler would run on", async () => {
    const scenario = presentationScenario(feed(() => new AbortController().signal)).givenTheRequest("GET", "/feed").expectItToSend(new Ask("feed")).givenTheApplicationKeepsRunning();
    await expect(scenario.expectTheStreamToStartWith(200, [{ data: 1 }])).rejects.toThrow('the signal that went with Ask {"question":"feed"} did not abort when the client left');
  });

  test("an application that keeps running never answers: the route writes on, and no answer comes between its events", async () => {
    const app = route((request, bus) => new Response(new ReadableStream<Uint8Array>({
      start(stream) {
        const write = (data: unknown) => { stream.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`)); };
        bus.send(new Ask("feed"), { signal: request.signal }).then(() => { write("answered"); }, () => { write("failed"); });
        void (async () => {
          for (const step of [1, 2]) {
            await flushPromises();
            write(step);
          }
        })();
      }
    })));
    await presentationScenario(app).givenTheRequest("GET", "/feed").expectItToSend(new Ask("feed")).givenTheApplicationKeepsRunning()
      .expectTheStreamToStartWith(200, [{ data: 1 }, { data: 2 }]);
  });

  test("a stream whose application keeps running writes what the application published", async () => {
    const app = application((bus, events, report) => new AskStreamController(bus, events, events, report));
    await presentationScenario(app).givenTheRequest("GET", "/ask").expectItToSend(new Ask("hello")).givenTheApplicationPublishes(new Said("first")).givenTheApplicationKeepsRunning()
      .expectTheStreamToStartWith(200, [{ event: "said", id: "first", data: { word: "first" } }]);
  });

  test("a stream that does not send what the test expects fails it, whole or by its start", async () => {
    const scenario = () => presentationScenario(route(() => new Response("data: 1\n\n"))).givenTheRequest("GET", "/feed").expectItToSend(new Ask("feed"));
    await expect(scenario().expectTheStreamToBe(200, [{ data: 1 }])).rejects.toThrow('messages the application was expected to send: [{"question":"feed"}]');
    await expect(scenario().expectTheStreamToStartWith(200, [{ data: 1 }])).rejects.toThrow('messages the application was expected to send: [{"question":"feed"}]');
  });

  test("a stream of another status, or with other headers, fails the test", async () => {
    const scenario = () => presentationScenario(route(() => new Response("data: 1\n\n", { headers: { "content-type": "text/event-stream" } }))).givenTheRequest("GET", "/feed");
    await expect(scenario().expectTheStreamToBe(201, [{ data: 1 }])).rejects.toThrow("expected 200 to be 201");
    await expect(scenario().expectTheStreamToBe(200, [{ data: 1 }], { "content-type": "text/plain" })).rejects.toThrow("header content-type");
    await expect(scenario().expectTheStreamToBe(200, [{ data: 1 }], { "cache-control": "no-cache" })).rejects.toThrow("header cache-control");
  });

  test("a stream needs its request first", async () => {
    await expect(presentationScenario(application()).expectTheStreamToBe(200, [])).rejects.toThrow("PresentationScenario: call givenTheRequest(...) before reading its stream.");
  });
});

describe("the request of a presentation test", () => {
  /** A route that answers what it got: the method, the type and the text of the body, and the header x-trace. */
  const echo = () => route(async request => Response.json({ method: request.method, type: request.headers.get("content-type"), text: await request.text(), trace: request.headers.get("x-trace") }));
  const got = (type: unknown, text: string, trace: string | null = null) => ({ method: "POST", type, text, trace });

  test("a request without a body sends none, and no type", async () => {
    await presentationScenario(echo()).givenTheRequest("POST", "/echo").expectTheResponseToBe(200, got(null, ""));
  });

  test("a body is sent as JSON; a string is the text of the body as it is", async () => {
    await presentationScenario(echo()).givenTheRequest("POST", "/echo", { text: "Hi" }).expectTheResponseToBe(200, got("application/json", '{"text":"Hi"}'));
    await presentationScenario(echo()).givenTheRequest("POST", "/echo", "{not json").expectTheResponseToBe(200, got("application/json", "{not json"));
  });

  test("a FormData is sent as a form with its files, URLSearchParams as a form of URL encoding", async () => {
    const form = new FormData();
    form.append("text", "Hi");
    await presentationScenario(echo()).givenTheRequest("POST", "/echo", form).expectTheResponseToBe(200, got(expect.stringMatching(/^multipart\/form-data; boundary=/), expect.stringContaining('name="text"\r\n\r\nHi')));
    await presentationScenario(echo()).givenTheRequest("POST", "/echo", new URLSearchParams({ text: "Hi" })).expectTheResponseToBe(200, got("application/x-www-form-urlencoded;charset=UTF-8", "text=Hi"));
  });

  test("the headers of the test go with the request, over the type that its body gives", async () => {
    await presentationScenario(echo()).givenTheRequest("POST", "/echo", "Hi", { "content-type": "text/plain", "x-trace": "t1" }).expectTheResponseToBe(200, got("text/plain", "Hi", "t1"));
  });

  test("reads the status, the body and the headers of the response, null for a header that it does not have", async () => {
    const app = route(() => Response.json({ id: "n1" }, { status: 201, headers: { location: "/notes/n1" } }));
    await presentationScenario(app).givenTheRequest("GET", "/notes").expectTheResponseToBe(201, { id: "n1" }, { location: "/notes/n1", "retry-after": null });
  });

  test("a response of another status, body or headers fails the test", async () => {
    const scenario = () => presentationScenario(route(() => Response.json({ id: "n1" }, { status: 201 }))).givenTheRequest("GET", "/notes");
    await expect(scenario().expectTheResponseToBe(200, { id: "n1" })).rejects.toThrow("expected 201 to be 200");
    await expect(scenario().expectTheResponseToBe(201, { id: "n2" })).rejects.toThrow("expected");
    await expect(scenario().expectTheResponseToBe(201, { id: "n1" }, { location: "/notes/n1" })).rejects.toThrow("header location");
  });

  test("a response without a body passes only a test that expects none", async () => {
    await presentationScenario(route(() => new Response(null, { status: 204 }))).givenTheRequest("DELETE", "/notes/n1").expectTheResponseToBe(204);
    await expect(presentationScenario(route(() => Response.json({ id: "n1" }))).givenTheRequest("GET", "/notes").expectTheResponseToBe(200)).rejects.toThrow("expected");
  });

  test("a response checks that the application sent what the test expects", async () => {
    const scenario = presentationScenario(route(() => new Response(null, { status: 204 }))).givenTheRequest("DELETE", "/notes/n1").expectItToSend(new Ask("delete"));
    await expect(scenario.expectTheResponseToBe(204)).rejects.toThrow('messages the application was expected to send: [{"question":"delete"}]');
  });

  test("a response needs its request first", async () => {
    await expect(presentationScenario(application()).expectTheResponseToBe(200)).rejects.toThrow("PresentationScenario: call givenTheRequest(...) before expectTheResponseToBe(...).");
  });
});

describe("the timer of a presentation test", () => {
  /** Asks its question every minute. */
  class AskEveryMinute extends TimerController<Ask> {
    readonly every = 60_000;
    protected toDto(): Ask { return new Ask("time"); }
  }

  /** A presentation application whose turn of a timer runs AskEveryMinute, as startPresentationApplication runs the timer of the test. */
  function timed() {
    const app = application();
    return { ...app, tick: async () => {
      const turn = new AskEveryMinute(app.messageBus, error => { app.reportedErrors.push(error); });
      await turn.tick();
      return turn.every;
    } };
  }

  test("runs one turn of the timer: it runs every so many milliseconds, sends what the test expects, and reports no error", async () => {
    await presentationScenario(timed()).givenTheTimer(AskEveryMinute).expectItToSend(new Ask("time")).givenTheApplicationReplies(undefined).expectTheTurnToRunEvery(60_000);
  });

  test("a timer of another rhythm, a turn that reports an error, or one that does not send what the test expects, fails the test", async () => {
    await expect(presentationScenario(timed()).givenTheTimer(AskEveryMinute).expectItToSend(new Ask("time")).givenTheApplicationReplies(undefined).expectTheTurnToRunEvery(30_000)).rejects.toThrow("expected 60000 to be 30000");
    await expect(presentationScenario(timed()).givenTheTimer(AskEveryMinute).expectItToSend(new Ask("time")).givenTheApplicationFails(new Error("boom")).expectTheTurnToRunEvery(60_000)).rejects.toThrow("expected [ Error: boom ] to deeply equal []");
    await expect(presentationScenario(timed()).givenTheTimer(AskEveryMinute).expectItToSend(new Ask("time")).givenTheApplicationReplies(undefined).expectItToSend(new Ask("other")).expectTheTurnToRunEvery(60_000)).rejects.toThrow('messages the application was expected to send: [{"question":"other"}]');
  });

  test("a turn needs its timer first", async () => {
    await expect(presentationScenario(timed()).expectTheTurnToRunEvery(60_000)).rejects.toThrow("PresentationScenario: call givenTheTimer(...) before expectTheTurnToRunEvery(...).");
  });
});
