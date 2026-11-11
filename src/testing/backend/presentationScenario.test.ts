import { describe, expect, test } from "vitest";
import { DomainEvent } from "../../DomainEvent.js";
import type { ContextEvents } from "../../messaging/ContextEvents.js";
import { SocketController } from "../../messaging/SocketController.js";
import { FakeMessageBus } from "../shared/FakeMessageBus.js";
import { presentationScenario } from "./presentationScenario.js";

class Ask { constructor(readonly question: string) {} }
class Said extends DomainEvent { constructor(readonly word: string) { super(); } }

/** Writes the output of its opening, and the words said; each message of the client asks a question too. */
class AskSocketController extends SocketController<Ask, string> {
  protected toDto(): Ask { return new Ask("hello"); }
  protected toMessage(event: DomainEvent): string | undefined { return event instanceof Said ? event.word : undefined; }
  protected toOutputMessage(output: string): string {
    if (output === "unwritable") throw new Error("cannot write");
    return output;
  }
  protected override toMessageDto(text: string): object { return new Ask(text); }
  protected override toAnswer(output: unknown): string { return String(output); }
}

/** A presentation application whose only route is the socket controller, over a FakeMessageBus, as startPresentationApplication gives it. */
function application() {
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
  const controller = new AskSocketController(messageBus, events, events, error => { reportedErrors.push(error); });
  return { messageBus, reportedErrors, tick: () => Promise.resolve(0), fetch: (request: Request) => controller.handle(request) };
}

const internal = JSON.stringify({ event: "problem", data: { type: "urn:caits:problem:internal-server-error", title: "Internal server error", status: 500 } });

describe("the presentation test of a socket controller", () => {
  test("opens the socket with the handshake of a browser, sends the messages of the client, and reads what the socket writes", async () => {
    const app = application();
    await presentationScenario(app)
      .givenTheSocket("/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationPublishes(new Said("first"))
      .givenTheApplicationReplies("hi")
      .givenTheClientSends("again")
      .expectItToSend(new Ask("again"))
      .givenTheApplicationReplies("hi again")
      .expectTheSocketToReceive("first", "hi", "hi again");
  });

  test("a socket that the server keeps open passes only when the controller reported no error", async () => {
    const app = application();
    const scenario = presentationScenario(app)
      .givenTheSocket("/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationReplies("hi")
      .givenTheClientSends("broken")
      .expectItToSend(new Ask("broken"))
      .givenTheApplicationFails(new Error("boom"));

    await expect(scenario.expectTheSocketToReceive("hi", internal)).rejects.toThrow("the errors that the controller reported");
    expect(app.reportedErrors).toEqual([new Error("boom")]);
  });

  test("a socket whose controller reports the errors that the test expects passes: a failure that it did not expect, or one that does not come, fails", async () => {
    const failing = () => presentationScenario(application())
      .givenTheSocket("/ask")
      .expectItToSend(new Ask("hello"))
      .givenTheApplicationReplies("hi")
      .givenTheClientSends("broken")
      .expectItToSend(new Ask("broken"))
      .givenTheApplicationFails(new Error("boom"));
    await failing().expectItToReport(new Error("boom")).expectTheSocketToReceive("hi", internal);
    await expect(failing().expectItToReport(new Error("other")).expectTheSocketToReceive("hi", internal)).rejects.toThrow("the errors that the controller reported");
    const quiet = presentationScenario(application()).givenTheSocket("/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("hi");
    await expect(quiet.expectItToReport(new Error("boom")).expectTheSocketToReceive("hi")).rejects.toThrow("the errors that the controller reported");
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
    await expect(open.expectTheSocketToClose(1011, "hi")).rejects.toThrow("the code of the close");
    const closed = presentationScenario(application()).givenTheSocket("/ask").expectItToSend(new Ask("hello")).givenTheApplicationReplies("unwritable");
    await expect(closed.expectTheSocketToReceive(internal)).rejects.toThrow("the server closed the socket");
  });

  test("a socket that the controller refuses tells its response", async () => {
    const scenario = presentationScenario(application()).givenTheSocket("/ask", { "sec-websocket-version": "8" });
    await expect(scenario.expectTheSocketToClose(1011)).rejects.toThrow("The socket did not open: the controller answered 400");
  });
});
