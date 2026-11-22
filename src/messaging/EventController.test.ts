import { describe, expect, test, vi } from "vitest";
import { DomainEvent } from "../DomainEvent.js";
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
  return { received, reported, controller: new TalkEventController(rooms, reportError) };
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

  test("an error is reported to the console unless the controller is told where", () => {
    const written: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((error: unknown) => { written.push(error); });
    try {
      new TalkEventController(new Rooms()).hear(new Thought("dark"));
    } finally { spy.mockRestore(); }
    expect(written).toEqual([new Error("cannot tell")]);
  });
});
