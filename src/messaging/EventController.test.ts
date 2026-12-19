import { describe, expect, test, vi } from "vitest";
import { DomainEvent } from "../DomainEvent.js";
import { problem } from "./Controller.js";
import { answer, giveAnswers } from "./ErrorResponses.js";
import { EventController, on } from "./EventController.js";
import { Request } from "./Request.js";
import { Rooms } from "./Rooms.js";

class Said extends DomainEvent { constructor(readonly word: string) { super(); } }
class Shouted extends Said {}
class Thought extends DomainEvent { constructor(readonly idea: string) { super(); } }

/** Tells the room of the talk each word that a handler says, and the room of the minds each idea, unless it is too dark to tell. */
class TalkEventController extends EventController {
  protected readonly listens = [
    on(Said, ({ word }) => { this.rooms.to("talk").emit("said", word); }),
    on(Thought, ({ idea }) => {
      if (idea === "dark") throw new Error("cannot tell");
      this.rooms.to("minds").emit("thought", idea);
    }),
    on(Said, ({ word }) => { this.rooms.to("talk").emit("counted", word.length); })
  ];
}

/** A controller over rooms that one socket joined: the talk, and the minds. */
function setUp() {
  const reported: unknown[] = [];
  const reportError = (error: unknown) => { reported.push(error); };
  const rooms = new Rooms(reportError);
  const received: unknown[] = [];
  const request = new Request(new globalThis.Request("http://localhost/talk"));
  rooms.join(request, "talk");
  rooms.join(request, "minds");
  rooms.open(request, { send: text => { received.push(JSON.parse(text)); }, close: () => {} });
  return { received, reported, rooms, reportError, controller: new TalkEventController(rooms, reportError) };
}

class Unwelcome extends Error {}
class Late extends Error {}
/** A handler that failed, for the answer that a room follows. */
class Failed extends DomainEvent { constructor(readonly room: string, readonly error: unknown) { super(); } }

/** Ends the room of each answer that failed with the problem of its error. */
class FailedEventController extends EventController {
  protected readonly listens = [on(Failed, ({ room, error }) => { this.rooms.to(room).end("problem", this.problemOf(error)); })];
}

/** The internal server error, as a socket reads it: it tells nothing. */
const INTERNAL = { event: "problem", data: { type: "urn:caits:problem:internal-server-error", title: "Internal server error", status: 500 } };

/** A controller that ends the rooms of the answers that failed, over the rooms of a socket, with these error responses. */
function failing(...answers: Parameters<typeof giveAnswers>[1]) {
  const { received, reported, rooms, reportError } = setUp();
  const controller = new FailedEventController(rooms, reportError);
  giveAnswers(controller, answers);
  return { received, reported, controller };
}

describe("EventController", () => {
  test("gives an event to each line that listens to it, in the order of the lines: each line writes its message to a room", () => {
    const { controller, received, reported } = setUp();

    controller.hear(new Said("Hello"));

    expect(received).toEqual([{ event: "said", data: "Hello" }, { event: "counted", data: 5 }]);
    expect(reported).toEqual([]);
  });

  test("a line runs only for an event of its class, or of a class that extends it", () => {
    const { controller, received } = setUp();

    controller.hear(new Thought("an idea"));
    controller.hear(new Shouted("HEY"));

    expect(received).toEqual([{ event: "thought", data: "an idea" }, { event: "said", data: "HEY" }, { event: "counted", data: 3 }]);
  });

  test("a line gets the event itself, and no event of another class", () => {
    const heard: DomainEvent[] = [];
    const line = on(Said, event => { heard.push(event); });
    const said = new Said("Hello");

    line(new Thought("an idea"));
    line(said);

    expect(heard).toEqual([said]);
    expect(heard[0]).toBe(said);
  });

  test("a line that fails is reported, and the other lines run", () => {
    const steps: string[] = [];
    const reported: unknown[] = [];
    class FailingEventController extends EventController {
      protected readonly listens = [
        on(Said, () => { steps.push("first"); }),
        on(Said, () => { throw new Error("cannot tell"); }),
        on(Said, () => { steps.push("last"); })
      ];
    }

    new FailingEventController(new Rooms(), error => reported.push(error)).hear(new Said("Hello"));

    expect(steps).toEqual(["first", "last"]);
    expect(reported).toEqual([new Error("cannot tell")]);
  });

  test("a message that a room cannot write is an error of its line: it is reported", () => {
    const { controller, received, reported } = setUp();
    class Hidden extends Thought { constructor() { super(undefined as never); } }

    controller.hear(new Thought("dark"));
    controller.hear(new Hidden());

    expect(received).toEqual([]);
    expect(reported).toEqual([new Error("cannot tell"), new TypeError("The data of a server-sent event is a value of JSON, not undefined")]);
  });

  test("an answer that failed ends its room with the problem of its error, as the first line of the error responses of its context that answers it gives it, without a request", () => {
    const asked: unknown[] = [];
    const { controller, received, reported } = failing(
      answer(Unwelcome, (error, request) => { asked.push(request); return problem(403, "unwelcome", "Unwelcome", error.message, { who: "Ada" }); }),
      answer(Error, () => problem(418, "any-error", "Any error"))
    );

    controller.hear(new Failed("talk", new Unwelcome("go away")));
    controller.hear(new Failed("minds", new Late()));

    expect(received).toEqual([
      { event: "problem", data: { type: "urn:caits:problem:unwelcome", title: "Unwelcome", status: 403, detail: "go away", who: "Ada" } },
      { event: "problem", data: { type: "urn:caits:problem:any-error", title: "Any error", status: 418 } }
    ]);
    expect(asked).toEqual([undefined]);
    expect(reported).toEqual([]);
  });

  test("an error that no line answers is an internal server error, which tells nothing: the controller reports the error", () => {
    const { controller, received, reported } = failing(answer(Unwelcome, () => problem(403, "unwelcome", "Unwelcome")));
    const failure = new Error("disk full");

    controller.hear(new Failed("talk", failure));

    expect(received).toEqual([INTERNAL]);
    expect(reported).toEqual([failure]);
  });

  test("a line that answers with a response that problem() did not make, or that comes later, gives no problem: an internal server error, and the controller reports the line", () => {
    const { controller, received, reported } = failing(
      answer(Unwelcome, () => new Response("unwelcome", { status: 403 })),
      answer(Late, () => Promise.resolve(problem(410, "late", "Late")))
    );
    const [unwelcome, late] = [new Unwelcome(), new Late()];

    controller.hear(new Failed("talk", unwelcome));
    controller.hear(new Failed("minds", late));

    const said = "A line of the error responses answers this error with a response that problem() did not make: an event controller writes only a problem";
    expect(received).toEqual([INTERNAL, INTERNAL]);
    expect(reported).toEqual([new Error(said, { cause: unwelcome }), new Error(said, { cause: late })]);
    expect(reported.map(error => (error as Error).cause)).toEqual([unwelcome, late]);
  });

  test("an error is reported to the console unless the controller is told where", () => {
    const written: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((error: unknown) => { written.push(error); });
    try {
      new TalkEventController(new Rooms()).hear(new Thought("dark"));
    } finally { spy.mockRestore(); }
    expect(written).toEqual([new Error("cannot tell")]);
  });
});
