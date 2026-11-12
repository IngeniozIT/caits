import { describe, expect, test } from "vitest";
import { DomainEvent } from "../../DomainEvent.js";
import type { ContextEvents } from "../../messaging/ContextEvents.js";
import type { MessageBus } from "../../messaging/MessageBus.js";
import type { ReportError } from "../../messaging/ReportError.js";
import { SocketController, type SocketMessage } from "../../messaging/SocketController.js";
import type { ServerSentEvent } from "../../messaging/sse.js";
import { StreamController } from "../../messaging/StreamController.js";
import { FakeMessageBus } from "../shared/FakeMessageBus.js";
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
