import { describe, expect, test } from "vitest";
import { DomainEvent } from "../../DomainEvent.js";
import { Controller } from "../../messaging/Controller.js";
import { EventController, on } from "../../messaging/EventController.js";
import type { MessageBus } from "../../messaging/MessageBus.js";
import type { ReportError } from "../../messaging/ReportError.js";
import { Request as KernelRequest } from "../../messaging/Request.js";
import { Rooms } from "../../messaging/Rooms.js";
import { SocketController, type SocketMessage } from "../../messaging/SocketController.js";
import { StartController } from "../../messaging/StartController.js";
import { TimerController } from "../../messaging/TimerController.js";
import { type Socket, upgradeOf } from "../../messaging/upgrades.js";
import { FakeMessageBus } from "../shared/FakeMessageBus.js";
import { FakeScheduler } from "../shared/FakeScheduler.js";
import { flushPromises } from "../shared/time.js";
import type { RoomMessage } from "./presentationApplication.js";
import { presentationScenario } from "./presentationScenario.js";

class Ask { constructor(readonly question: string) {} }
class Said extends DomainEvent { constructor(readonly sentence: string) { super(); } }
class Shouted extends DomainEvent { constructor(readonly word: string) { super(); } }
class Thought extends DomainEvent {}
class Finished extends DomainEvent {}

/** Joins the room of the words, and writes the output of its opening; each message of the client asks a question too. */
class AskSocketController extends SocketController<Ask, string> {
  protected toDto(request: KernelRequest): Ask {
    this.rooms.join(request, "words");
    return new Ask("hello");
  }
  protected toOutputMessage(output: string): SocketMessage { return { event: "answer", data: output }; }
  protected override toMessageDto(message: unknown): object { return new Ask((message as { question: string }).question); }
  protected override toAnswer(output: unknown): SocketMessage { return { event: "answer", data: output }; }
  protected override async toErrorMessage(error: unknown, request: KernelRequest, message?: unknown): Promise<SocketMessage> {
    if (error instanceof Error && error.message === "unwritable") throw new Error("cannot write");
    return super.toErrorMessage(error, request, message);
  }
}

/** Joins the room of the words, then streams: the output of its handler first, then each message of the room. */
class FollowHttpController extends Controller<Ask, string> {
  constructor(bus: MessageBus, private readonly rooms: Rooms, reportError?: ReportError) {
    super(bus, reportError);
  }
  protected toDto(request: KernelRequest): Ask {
    this.rooms.join(request, "words");
    return new Ask("hello");
  }
  protected toResponse(output: string, request: KernelRequest): Response { return this.rooms.stream(request, { event: "state", id: "0", data: output }); }
}

/** Writes each word of a sentence said to the room of the words; a word shouted goes to the neighbours too. */
class WordsEventController extends EventController {
  protected readonly listens = [
    on(Said, ({ sentence }) => {
      if (sentence === "unspeakable") throw new Error("cannot say");
      for (const word of sentence.split(" ")) this.rooms.to("words").emit("said", word);
    }),
    on(Shouted, ({ word }) => {
      this.rooms.to("words").emit("said", word);
      this.rooms.to("neighbours").emit("noise", word);
    }),
    on(Finished, () => {
      this.rooms.to("words").emit("said", "bye");
      this.rooms.to("words").end("finished", "done");
    })
  ];
}

/** The rooms of a presentation application: they keep each message that a room receives, as those of startPresentationApplication. */
class RecordingRooms extends Rooms {
  readonly received: RoomMessage[] = [];

  override to(room: string) {
    const connections = super.to(room);
    return {
      emit: (event: string, data: unknown) => {
        this.received.push({ room, event, data });
        connections.emit(event, data);
      },
      end: (event: string, data: unknown) => {
        this.received.push({ room, event, data, ends: true });
        connections.end(event, data);
      }
    };
  }
}

type Route = { handle(request: Request): Promise<Response> };

/**
 * A presentation application whose only route is the controller, over a FakeMessageBus, as startPresentationApplication gives it. Its
 * rooms keep a silent stream alive with the time of the test, which never moves; its only event controller is WordsEventController.
 */
function application(build: (bus: MessageBus, rooms: Rooms, report: ReportError) => Route = (bus, rooms, report) => new AskSocketController(bus, rooms, report)) {
  const messageBus = new FakeMessageBus();
  const reportedErrors: unknown[] = [];
  const report: ReportError = error => { reportedErrors.push(error); };
  const scheduler = new FakeScheduler();
  const rooms = new RecordingRooms(report, scheduler);
  const route = build(messageBus, rooms, report);
  const words = new WordsEventController(rooms, report);
  return { messageBus, reportedErrors, rooms, scheduler, hear: (event: DomainEvent) => { words.hear(event); }, start: () => Promise.resolve(), tick: () => Promise.resolve(0), fetch: (request: Request) => route.handle(request) };
}

/** A route that answers each request with what `answer` gives: a controller that the test writes by hand. */
const route = (answer: (request: Request, bus: MessageBus, rooms: Rooms) => Response | Promise<Response>) =>
  application((bus, rooms) => ({ handle: async request => answer(request, bus, rooms) }));

/** What the connection of a socket hears: whether it closed, and what the route does with each message of the client. */
type Heard = { closed: boolean; onMessage: (text: string) => void };

/**
 * A route that accepts the socket of each request, then runs `open` with it, and with what the connection hears: a socket that the test
 * writes by hand. It answers 200 once the socket opens.
 */
const socketRoute = (open: (opened: { socket: Socket; heard: Heard; bus: MessageBus; rooms: Rooms; request: Request }) => void) => route((request, bus, rooms) => {
  const heard: Heard = { closed: false, onMessage: () => undefined };
  const socket = upgradeOf(request)?.accept({ pingMs: 30_000, maxSize: 65_536, onMessage: text => { heard.onMessage(text); }, onClose: () => { heard.closed = true; } });
  if (socket) open({ socket, heard, bus, rooms, request });
  return new Response(null, { status: socket ? 200 : 400 });
});

/** Writes a tick every two turns, `{ event: "tick", data: n }`, until the client leaves, or until the tick `last`, which closes the socket. */
function ticks(socket: Socket, heard: Heard, last = Infinity): void {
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
const said = (data: unknown) => ({ event: "said", data });

const encoder = new TextEncoder();

/** A stream that writes this text, then stays open, as a stream of the rooms. */
const open = (text: string, cancel?: () => void) => new Response(new ReadableStream<Uint8Array>({ start(stream) { stream.enqueue(encoder.encode(text)); }, cancel }));

describe("the presentation test of a socket controller", () => {
  test("opens the socket with the handshake of a browser, sends the messages of the client, and reads what the socket writes", async () => {
    await presentationScenario(application())
      .givenTheSocket("/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationReplies("hi")
      .givenTheClientSends({ question: "again" }, { question: "last" })
      .expectItToSend(new Ask("again"))
      .givenTheApplicationReplies("hi again")
      .expectItToSend(new Ask("last"))
      .givenTheApplicationReplies("bye")
      .expectTheSocketToReceive(answer("hi"), answer("hi again"), answer("bye"));
  });

  test("the socket receives, once it is open, the messages of the rooms that its controller joined, in their order", async () => {
    await presentationScenario(application())
      .givenTheSocket("/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationReplies("hi")
      .givenTheRoomReceives("words", "said", "first")
      .givenTheRoomReceives("elsewhere", "said", "lost")
      .givenTheRoomReceives("words", "said", { word: "second" })
      .givenTheClientSends({ question: "again" })
      .expectItToSend(new Ask("again"))
      .givenTheApplicationReplies("hi again")
      .expectTheSocketToReceive(answer("hi"), said("first"), said({ word: "second" }), answer("hi again"));
  });

  test("the socket receives the last message of a room that ends, and stays open: it leaves only that room", async () => {
    await presentationScenario(application())
      .givenTheSocket("/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationReplies("hi")
      .givenTheRoomEnds("words", "finished", "done")
      .givenTheRoomReceives("words", "said", "lost")
      .givenTheClientSends({ question: "again" })
      .expectItToSend(new Ask("again"))
      .givenTheApplicationReplies("hi again")
      .expectTheSocketToReceive(answer("hi"), { event: "finished", data: "done" }, answer("hi again"));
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

  /** The client asks a question whose handler fails with "boom": the controller reports the error. */
  const failing = () => presentationScenario(application())
    .givenTheSocket("/ask")
    .expectItToSend(new Ask("hello"))
    .givenTheApplicationReplies("hi")
    .givenTheClientSends({ question: "broken" })
    .expectItToSend(new Ask("broken"))
    .givenTheApplicationFails(new Error("boom"));

  test("a socket whose controller reports the errors that the test expects passes", async () => {
    await failing().expectItToReport(new Error("boom")).expectTheSocketToReceive(answer("hi"), internal);
  });

  test("a socket whose controller reports an error that the test does not expect fails", async () => {
    await expect(failing().expectItToReport(new Error("other")).expectTheSocketToReceive(answer("hi"), internal)).rejects.toThrow("the errors that the controller reported");
  });

  test("a socket whose controller does not report the error that the test expects fails", async () => {
    const quiet = presentationScenario(application()).givenTheSocket("/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("hi");
    await expect(quiet.expectItToReport(new Error("boom")).expectTheSocketToReceive(answer("hi"))).rejects.toThrow("the errors that the controller reported");
  });

  /** The client asks a question whose error the controller cannot write: the server closes the socket (1011). */
  const closing = (app = application()) => presentationScenario(app)
    .givenTheSocket("/ask")
    .expectItToSend(new Ask("hello"))
    .givenTheApplicationReplies("hi")
    .givenTheClientSends({ question: "broken" })
    .expectItToSend(new Ask("broken"))
    .givenTheApplicationFails(new Error("unwritable"));

  test("a socket that the server closes: the messages that it wrote, then the code of the close; the errors are those that the application reported", async () => {
    const app = application();
    await closing(app).expectTheSocketToClose(1011, answer("hi"));
    expect(app.reportedErrors).toEqual([new Error("unwritable"), new Error("cannot write")]);
  });

  test("a socket that the server does not close fails a test that expects the close, as a close fails a test that expects none", async () => {
    const kept = presentationScenario(application()).givenTheSocket("/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("hi");
    await expect(kept.expectTheSocketToClose(1011, answer("hi"))).rejects.toThrow("the code of the close");
    await expect(closing().expectTheSocketToReceive(answer("hi"))).rejects.toThrow("the server closed the socket");
  });

  test("a socket that closes with another code, or after other messages than the test expects, fails it", async () => {
    await expect(closing().expectTheSocketToClose(1000, answer("hi"))).rejects.toThrow("the code of the close");
    await expect(closing().expectTheSocketToClose(1011, answer("unwritable"))).rejects.toThrow("expected");
  });

  test("a request that the controller refuses opens no socket: the test reads its response", async () => {
    await presentationScenario(application())
      .givenTheSocket("/ask", { "sec-websocket-version": "8" })
      .expectTheResponseToBe(400, expect.objectContaining({ status: 400, title: "Invalid WebSocket handshake" }), { "sec-websocket-version": "13" });
  });
});

describe("the socket of a presentation test", () => {
  test("asks for the socket as a browser does: the headers of its handshake, then those of the test", async () => {
    let headers: Record<string, string> = {};
    const app = socketRoute(({ socket, request }) => {
      headers = Object.fromEntries(request.headers);
      socket.close(1000, "done");
    });
    await presentationScenario(app).givenTheSocket("/ask", { cookie: "session=s1" }).expectTheSocketToClose(1000);

    expect(headers).toEqual({ connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", cookie: "session=s1" });
  });

  test("reads as many messages as the test expects, however many turns they take: a socket that writes on passes with its first ones", async () => {
    await presentationScenario(socketRoute(({ socket, heard }) => { ticks(socket, heard); })).givenTheSocket("/ticks").expectTheSocketToReceive(tick(1), tick(2));
  });

  test("a message more than the test expects, which the socket writes one turn after the last one, fails the test", async () => {
    const app = socketRoute(({ socket }) => {
      socket.send(JSON.stringify(tick(1)));
      void flushPromises().then(() => { socket.send(JSON.stringify(tick(2))); });
    });
    await expect(presentationScenario(app).givenTheSocket("/ticks").expectTheSocketToReceive(tick(1))).rejects.toThrow("expected");
  });

  test("lets the socket run until it closes, however many turns that takes", async () => {
    await presentationScenario(socketRoute(({ socket, heard }) => { ticks(socket, heard, 2); })).givenTheSocket("/ticks").expectTheSocketToClose(1000, tick(1), tick(2));
  });

  test("a socket that the server closed sends nothing more, as a socket of the server", async () => {
    const app = socketRoute(({ socket }) => {
      socket.close(1000, "done");
      socket.send(JSON.stringify(tick(1)));
    });
    await presentationScenario(app).givenTheSocket("/ticks").expectTheSocketToClose(1000);
  });

  test("gives the rooms their messages once the socket is open, then sends the messages of the client", async () => {
    const app = socketRoute(({ socket, heard, rooms, request }) => {
      const connection = new KernelRequest(request);
      rooms.join(connection, "words");
      rooms.open(connection, socket);
      heard.onMessage = text => { socket.send(text); };
    });
    await presentationScenario(app).givenTheSocket("/words")
      .givenTheClientSends({ event: "echo", data: 1 })
      .givenTheRoomReceives("words", "said", "first")
      .expectTheSocketToReceive(said("first"), { event: "echo", data: 1 });
  });

  test("checks, once the client left, that the application sent what the test expects", async () => {
    const scenario = presentationScenario(socketRoute(() => undefined)).givenTheSocket("/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("hi");
    await expect(scenario.expectTheSocketToReceive()).rejects.toThrow(new Error('messages the application was expected to send: [{"question":"hello"}]'));
  });

  test("waits one turn for what the route does once its client left, before it checks what the application sent", async () => {
    const app = socketRoute(({ heard, bus }) => {
      void (async () => {
        while (!heard.closed) await flushPromises();
        await bus.send(new Ask("bye"));
      })();
    });
    await presentationScenario(app).givenTheSocket("/ask").expectItToSend(new Ask("bye")).givenTheApplicationReplies(undefined).expectTheSocketToReceive();
  });

  test("a request whose route opens no socket tells the response of the route", async () => {
    const scenario = () => presentationScenario(route(() => new Response("no socket here", { status: 404 }))).givenTheSocket("/nowhere");
    await expect(scenario().expectTheSocketToReceive()).rejects.toThrow(new Error("The socket did not open: the controller answered 404 no socket here"));
    await expect(scenario().expectTheSocketToClose(1011)).rejects.toThrow(new Error("The socket did not open: the controller answered 404 no socket here"));
  });

  test("a step of the socket needs the socket first", async () => {
    const scenario = () => presentationScenario(application()).givenTheRequest("GET", "/ask");
    expect(() => scenario().givenTheClientSends("hi")).toThrow(new Error("PresentationScenario: call givenTheSocket(...) before givenTheClientSends(...)."));
    await expect(scenario().expectTheSocketToReceive()).rejects.toThrow(new Error("PresentationScenario: call givenTheSocket(...) before expectTheSocketToReceive(...)."));
    await expect(scenario().expectTheSocketToClose(1000)).rejects.toThrow(new Error("PresentationScenario: call givenTheSocket(...) before expectTheSocketToClose(...)."));
  });
});

describe("the presentation test of a controller that streams the messages of its rooms", () => {
  const following = () => application((bus, rooms, report) => new FollowHttpController(bus, rooms, report));
  const state = { event: "state", id: "0", data: "now" };
  const asked = (app = following()) => presentationScenario(app).givenTheRequest("GET", "/words").expectItToSend(new Ask("hello")).givenTheApplicationReplies("now");

  test("reads the start of the stream, as a browser reads it: the event of the controller, then the messages that its rooms receive, in their order", async () => {
    await asked()
      .givenTheRoomReceives("words", "said", { word: "first" })
      .givenTheRoomReceives("elsewhere", "said", { word: "lost" })
      .givenTheRoomReceives("words", "said", "second")
      .expectTheStreamToStartWith(200, [state, said({ word: "first" }), said("second")], { "content-type": "text/event-stream; charset=utf-8", "retry-after": null });
  });

  test("reads as many events as the test expects, then the client leaves: the stream ends, and nothing keeps it alive", async () => {
    const app = following();
    await asked(app).expectTheStreamToStartWith(200, [state]);

    expect(app.scheduler.pending).toBe(0);
  });

  test("the start of a stream given as a string is its text as it is, as long as the string", async () => {
    await asked().givenTheRoomReceives("words", "said", "first").expectTheStreamToStartWith(200, 'event: state\nid: 0\ndata: "now"\n\nevent: said\n');
    await asked().expectTheStreamToStartWith(200, 'event: state\nid: 0\ndata: "now"\n\n');
  });

  test("a start other than the test expects fails it", async () => {
    await expect(asked().expectTheStreamToStartWith(200, [{ ...state, data: "later" }])).rejects.toThrow("expected");
    await expect(asked().expectTheStreamToStartWith(200, 'event: state\nid: 1\n')).rejects.toThrow("expected");
  });

  test("reads the whole stream, until the last of its rooms ends: the event of the controller, the messages of its rooms, then the last one", async () => {
    const app = following();
    await asked(app)
      .givenTheRoomReceives("words", "said", "first")
      .givenTheRoomEnds("words", "finished", "done")
      .givenTheRoomReceives("words", "said", "lost")
      .expectTheStreamToBe(200, [state, said("first"), { event: "finished", data: "done" }], { "content-type": "text/event-stream; charset=utf-8", "retry-after": null });

    expect(app.scheduler.pending).toBe(0);
  });

  test("a whole stream given as a string is its text as it is", async () => {
    await asked().givenTheRoomEnds("words", "finished", "done").expectTheStreamToBe(200, 'event: state\nid: 0\ndata: "now"\n\nevent: finished\ndata: "done"\n\n: rooms-ended\n\n');
  });

  test("a stream that has not ended once its rooms got their messages fails the test: the client leaves, and nothing keeps the stream alive", async () => {
    const app = following();
    const error = new Error("PresentationScenario: the stream has not ended. A stream of the rooms ends when the last of its rooms ends: givenTheRoomEnds(...).");

    await expect(asked(app).givenTheRoomReceives("words", "said", "first").expectTheStreamToBe(200, [state, said("first")])).rejects.toThrow(error);
    expect(app.scheduler.pending).toBe(0);
  });

  test("a whole stream other than the test expects fails it: another event, one more or one less", async () => {
    const ended = () => asked().givenTheRoomReceives("words", "said", "first").givenTheRoomEnds("words", "finished", "done");
    await expect(ended().expectTheStreamToBe(200, [state, said("other"), { event: "finished", data: "done" }])).rejects.toThrow("expected");
    await expect(ended().expectTheStreamToBe(200, [state, { event: "finished", data: "done" }])).rejects.toThrow("expected");
    await expect(ended().expectTheStreamToBe(200, [state, said("first"), { event: "finished", data: "done" }, said("more")])).rejects.toThrow("expected");
    await expect(ended().expectTheStreamToBe(200, 'event: state\nid: 0\ndata: "now"\n\n')).rejects.toThrow("expected");
  });

  test("a whole stream checks what the application sent", async () => {
    const scenario = presentationScenario(following()).givenTheRequest("GET", "/words").expectItToSend(new Ask("hello")).givenTheApplicationReplies("now").expectItToSend(new Ask("more"))
      .givenTheRoomEnds("words", "finished", "done");
    await expect(scenario.expectTheStreamToBe(200, [state, { event: "finished", data: "done" }])).rejects.toThrow(new Error('messages the application was expected to send: [{"question":"more"}]'));
  });
});

describe("the events of a stream, as a browser reads them", () => {
  /** A route whose stream writes these chunks, each one the bytes of a text or bytes as they are, then ends: a stream that no controller writes. */
  const written = (...chunks: (string | number[])[]) => application(() => ({
    handle: () => Promise.resolve(new Response(new ReadableStream<Uint8Array>({
      start(stream) {
        for (const chunk of chunks) stream.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : new Uint8Array(chunk));
        stream.close();
      }
    })))
  }));

  test("a comment, a field that the test does not read and an event without data count for nothing", async () => {
    const text = ": keep-alive\n\nevent: said\n: a comment\nid: 7\nretry: 10\ndata: {\"word\":\"one\"}\n\nevent: ping\n\ndata: 2\n\n";
    await presentationScenario(written(text)).givenTheRequest("GET", "/ask").expectTheStreamToStartWith(200, [{ event: "said", id: "7", data: { word: "one" } }, { data: 2 }]);
  });

  test("the text after the last blank line is an event that has not ended: a test that expects it fails", async () => {
    const scenario = presentationScenario(written("data: 1\n\ndata: 2")).givenTheRequest("GET", "/ask");
    await expect(scenario.expectTheStreamToStartWith(200, [{ data: 1 }, { data: 2 }])).rejects.toThrow("expected");
  });

  test("a value follows its colon and one space, or none; the lines of data join with a line break; a line ends as a browser ends it", async () => {
    const text = "data:two words\ndata:  and a space\n\ndata\n\nid: 8\r\ndata: 5\r\n\r\ndata: 6\r\rdata: a: b\n\n";
    await presentationScenario(written(text)).givenTheRequest("GET", "/ask")
      .expectTheStreamToStartWith(200, [{ data: "two words\n and a space" }, { data: "" }, { id: "8", data: 5 }, { data: 6 }, { data: "a: b" }]);
  });

  test("the start of a stream reads a character that two chunks cut", async () => {
    const [first = 0, second = 0] = encoder.encode("é");
    await presentationScenario(written('data: "caf', [first], [second, ...encoder.encode('"\n\n')])).givenTheRequest("GET", "/ask")
      .expectTheStreamToStartWith(200, [{ data: "café" }]);
  });

  test("the start of a stream leaves out the events after those that the test expects, which came in the same chunk", async () => {
    await presentationScenario(written("data: 1\n\ndata: 2\n\n")).givenTheRequest("GET", "/ask").expectTheStreamToStartWith(200, [{ data: 1 }]);
  });

  test("a stream that ends before the events, or the text, that the test expects fails it", async () => {
    const scenario = () => presentationScenario(written("data: 1\n\n")).givenTheRequest("GET", "/ask");
    await expect(scenario().expectTheStreamToStartWith(200, [{ data: 1 }, { data: 2 }])).rejects.toThrow("expected");
    await expect(scenario().expectTheStreamToStartWith(200, "data: 1\n\ndata: 2\n\n")).rejects.toThrow("expected");
  });
});

describe("the stream of a presentation test", () => {
  test("the client leaves once the test read the start of the stream: the signal of its request aborts, and the reading of the stream ends", async () => {
    const seen: { signal?: AbortSignal; cancelled: boolean } = { cancelled: false };
    const app = route(request => {
      seen.signal = request.signal;
      return open("data: 1\n\n", () => { seen.cancelled = true; });
    });
    await presentationScenario(app).givenTheRequest("GET", "/feed").expectTheStreamToStartWith(200, [{ data: 1 }]);

    expect([seen.signal?.aborted, seen.cancelled]).toEqual([true, true]);
  });

  test("the client leaves a whole stream that has not ended: the signal of its request aborts, and the reading of the stream ends", async () => {
    const seen: { signal?: AbortSignal; cancelled: boolean } = { cancelled: false };
    const app = route(request => {
      seen.signal = request.signal;
      return open("data: 1\n\n", () => { seen.cancelled = true; });
    });
    await expect(presentationScenario(app).givenTheRequest("GET", "/feed").expectTheStreamToBe(200, [{ data: 1 }])).rejects.toThrow("the stream has not ended");

    expect([seen.signal?.aborted, seen.cancelled]).toEqual([true, true]);
  });

  test("gives the rooms their messages once the response came: a room that the route writes in its stream gives them after its first text", async () => {
    const app = route((request, _bus, rooms) => {
      const connection = new KernelRequest(request);
      rooms.join(connection, "words");
      return rooms.stream(connection, { data: "first" });
    });
    await presentationScenario(app).givenTheRequest("GET", "/words").givenTheRoomReceives("words", "said", "next")
      .expectTheStreamToStartWith(200, 'data: "first"\n\nevent: said\ndata: "next"\n\n');
  });

  test("waits one turn for what the route does once its client left, before it checks what the application sent", async () => {
    const app = route((request, bus) => {
      request.signal.addEventListener("abort", () => { void flushPromises().then(() => bus.send(new Ask("left"))); });
      return open("data: 1\n\n");
    });
    await presentationScenario(app).givenTheRequest("GET", "/feed").expectItToSend(new Ask("left")).givenTheApplicationReplies(undefined)
      .expectTheStreamToStartWith(200, [{ data: 1 }]);
  });

  test("a route that does not send what the test expects fails it", async () => {
    const scenario = presentationScenario(route(() => open("data: 1\n\n"))).givenTheRequest("GET", "/feed").expectItToSend(new Ask("feed"));
    await expect(scenario.expectTheStreamToStartWith(200, [{ data: 1 }])).rejects.toThrow(new Error('messages the application was expected to send: [{"question":"feed"}]'));
  });

  test("a stream of another status, or with other headers, fails the test", async () => {
    const scenario = () => presentationScenario(route(() => new Response("data: 1\n\n", { headers: { "content-type": "text/event-stream" } }))).givenTheRequest("GET", "/feed");
    await expect(scenario().expectTheStreamToStartWith(201, [{ data: 1 }])).rejects.toThrow("expected 200 to be 201");
    await expect(scenario().expectTheStreamToStartWith(200, [{ data: 1 }], { "content-type": "text/plain" })).rejects.toThrow("header content-type");
    await expect(scenario().expectTheStreamToStartWith(200, [{ data: 1 }], { "cache-control": "no-cache" })).rejects.toThrow("header cache-control");
  });

  test("a stream needs its request first", async () => {
    await expect(presentationScenario(application()).expectTheStreamToStartWith(200, [])).rejects.toThrow(new Error("PresentationScenario: call givenTheRequest(...) before reading its stream."));
    await expect(presentationScenario(application()).expectTheStreamToBe(200, [])).rejects.toThrow(new Error("PresentationScenario: call givenTheRequest(...) before reading its stream."));
  });

  test("a whole stream of another status, or with other headers, fails the test", async () => {
    const scenario = () => presentationScenario(route(() => new Response("data: 1\n\n", { headers: { "content-type": "text/event-stream" } }))).givenTheRequest("GET", "/feed");
    await scenario().expectTheStreamToBe(200, [{ data: 1 }], { "content-type": "text/event-stream" });
    await expect(scenario().expectTheStreamToBe(201, [{ data: 1 }])).rejects.toThrow("expected 200 to be 201");
    await expect(scenario().expectTheStreamToBe(200, [{ data: 1 }], { "content-type": "text/plain" })).rejects.toThrow("header content-type");
  });
});

describe("the presentation test of an event controller", () => {
  test("gives the event to the event controllers, and reads the messages that the room receives, in their order", () => {
    presentationScenario(application()).givenTheEvent(new Said("hello world")).expectTheRoomToReceive("words", said("hello"), said("world"));
  });

  test("the last message of a room is marked as the one that ends it: a test that expects it as a message that does not end the room fails", () => {
    const finished = () => presentationScenario(application()).givenTheEvent(new Finished());
    finished().expectTheRoomToReceive("words", said("bye"), { event: "finished", data: "done", ends: true });
    expect(() => { finished().expectTheRoomToReceive("words", said("bye"), { event: "finished", data: "done" }); }).toThrow("expected");
    expect(() => { presentationScenario(application()).givenTheEvent(new Said("bye")).expectTheRoomToReceive("words", { event: "said", data: "bye", ends: true }); }).toThrow("expected");
  });

  test("an event that no event controller listens to passes a test that expects no message", () => {
    presentationScenario(application()).givenTheEvent(new Thought()).expectTheRoomToReceive("words");
  });

  test("a message other than the test expects, in another order, one more or one less, fails the test", () => {
    const heard = () => presentationScenario(application()).givenTheEvent(new Said("hello world"));
    expect(() => { heard().expectTheRoomToReceive("words", said("hello"), said("you")); }).toThrow("expected");
    expect(() => { heard().expectTheRoomToReceive("words", said("world"), said("hello")); }).toThrow("expected");
    expect(() => { heard().expectTheRoomToReceive("words", said("hello")); }).toThrow("expected");
    expect(() => { heard().expectTheRoomToReceive("words", said("hello"), said("world"), said("again")); }).toThrow("expected");
  });

  test("a message that another room receives fails the test: no room receives a message that the test does not expect", () => {
    const shouted = () => presentationScenario(application()).givenTheEvent(new Shouted("hey"));
    expect(() => { shouted().expectTheRoomToReceive("words", said("hey")); }).toThrow("expected");
    expect(() => { presentationScenario(application()).givenTheEvent(new Said("hello")).expectTheRoomToReceive("neighbours", said("hello")); }).toThrow("expected");
  });

  const unspeakable = () => presentationScenario(application()).givenTheEvent(new Said("unspeakable"));

  test("an event controller that reports the error that the test expects passes the test", () => {
    unspeakable().expectItToReport(new Error("cannot say")).expectTheRoomToReceive("words");
  });

  test("an error of an event controller that the test does not expect fails the test", () => {
    expect(() => { unspeakable().expectTheRoomToReceive("words"); }).toThrow("the errors that the event controllers reported");
    expect(() => { unspeakable().expectItToReport(new Error("other")).expectTheRoomToReceive("words"); }).toThrow("the errors that the event controllers reported");
  });

  test("an error that the test expects but that no event controller reports fails the test", () => {
    const spoken = presentationScenario(application()).givenTheEvent(new Said("hello")).expectItToReport(new Error("cannot say"));
    expect(() => { spoken.expectTheRoomToReceive("words", said("hello")); }).toThrow("the errors that the event controllers reported");
  });

  test("the messages of a room need the event first", () => {
    expect(() => { presentationScenario(application()).expectTheRoomToReceive("words"); }).toThrow(new Error("PresentationScenario: call givenTheEvent(...) before expectTheRoomToReceive(...)."));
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
    await expect(scenario.expectTheResponseToBe(204)).rejects.toThrow(new Error('messages the application was expected to send: [{"question":"delete"}]'));
  });

  test("a response needs its request first", async () => {
    await expect(presentationScenario(application()).expectTheResponseToBe(200)).rejects.toThrow(new Error("PresentationScenario: call givenTheRequest(...) before expectTheResponseToBe(...)."));
  });
});

describe("the start of a presentation test", () => {
  /** Watches the notes once, when the backend starts. */
  class WatchNotes extends StartController<Ask> {
    protected toDto(): Ask { return new Ask("watch"); }
  }

  /** A presentation application whose start runs WatchNotes, as startPresentationApplication runs the start of the test. */
  function started() {
    const app = application();
    return { ...app, start: () => new WatchNotes(app.messageBus, error => { app.reportedErrors.push(error); }).start() };
  }

  test("runs the start: it sends what the test expects, and reports no error", async () => {
    await presentationScenario(started()).givenTheStart(WatchNotes).expectItToSend(new Ask("watch")).givenTheApplicationReplies(undefined).expectTheStartToRun();
  });

  test("a start that reports an error, or that does not send what the test expects, fails the test", async () => {
    await expect(presentationScenario(started()).givenTheStart(WatchNotes).expectItToSend(new Ask("watch")).givenTheApplicationFails(new Error("boom")).expectTheStartToRun()).rejects.toThrow("expected [ Error: boom ] to deeply equal []");
    await expect(presentationScenario(started()).givenTheStart(WatchNotes).expectItToSend(new Ask("watch")).givenTheApplicationReplies(undefined).expectItToSend(new Ask("other")).expectTheStartToRun()).rejects.toThrow(new Error('messages the application was expected to send: [{"question":"other"}]'));
  });

  test("a start needs its start controller first", async () => {
    await expect(presentationScenario(started()).expectTheStartToRun()).rejects.toThrow(new Error("PresentationScenario: call givenTheStart(...) before expectTheStartToRun(...)."));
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
    await expect(presentationScenario(timed()).givenTheTimer(AskEveryMinute).expectItToSend(new Ask("time")).givenTheApplicationReplies(undefined).expectItToSend(new Ask("other")).expectTheTurnToRunEvery(60_000)).rejects.toThrow(new Error('messages the application was expected to send: [{"question":"other"}]'));
  });

  test("a turn needs its timer first", async () => {
    await expect(presentationScenario(timed()).expectTheTurnToRunEvery(60_000)).rejects.toThrow(new Error("PresentationScenario: call givenTheTimer(...) before expectTheTurnToRunEvery(...)."));
  });
});
