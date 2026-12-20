import { getEventListeners } from "node:events";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { DomainEvent } from "../DomainEvent.js";
import { react, share, when, type Envelope } from "../messaging/ContextMap.js";
import { Controller, problem } from "../messaging/Controller.js";
import { answer } from "../messaging/ErrorResponses.js";
import { EventController, on } from "../messaging/EventController.js";
import { EventPublisher } from "../messaging/EventPublisher.js";
import { UnknownInputError } from "../messaging/InProcessMessageBus.js";
import { MessageBus } from "../messaging/MessageBus.js";
import { ReportError } from "../messaging/ReportError.js";
import { Request } from "../messaging/Request.js";
import { Rooms } from "../messaging/Rooms.js";
import { StartController } from "../messaging/StartController.js";
import { TimerController } from "../messaging/TimerController.js";
import { FakeMessageBus } from "../testing/shared/FakeMessageBus.js";
import { flushPromises } from "../testing/shared/time.js";
import { Token } from "../Token.js";
import { createBackend, type Backend, type Schedule } from "./createBackend.js";
import type { BackendModules } from "./discover.js";

type Context = BackendModules["contexts"][string];
type Handler = Context["useCases"][number]["handler"];

class Greeted extends DomainEvent { constructor(readonly name: string) { super(); } }
class Arrived extends DomainEvent { constructor(readonly name: string) { super(); } }
class Greet { constructor(readonly name: string) {} }
class Remember { constructor(readonly name: string) {} }
class Announce { constructor(readonly name: string) {} }
class Unknown {}
type Memory = string[];
const Memory = new Token<Memory>();
type Greeting = string;
const Greeting = new Token<Greeting>();
type Notes = string[];
const Notes = new Token<Notes>();
type Box = AsyncDisposable;
const Box = new Token<Box>();
type Lamp = Disposable;
const Lamp = new Token<Lamp>();

/** The handlers that the container built, in order. */
const built: string[] = [];

class GreetHandler {
  constructor(private readonly greeting: Greeting, private readonly events: EventPublisher<Greeted>) { built.push("GreetHandler"); }
  execute(input: Greet): string {
    this.events.publish(new Greeted(input.name));
    return `${this.greeting} ${input.name}`;
  }
}
class RememberHandler {
  constructor(private readonly memory: Memory) {}
  execute(input: Remember): string {
    this.memory.push(input.name);
    return `remembered ${input.name}`;
  }
}
class GreetController extends Controller<Greet, string> {
  protected toDto(request: Request): Greet { return new Greet(new URL(request.url).searchParams.get("name") ?? ""); }
  protected toResponse(output: string): Response { return new Response(output); }
}
class AnnounceHandler {
  constructor(private readonly events: EventPublisher<Arrived>) {}
  execute(input: Announce): string {
    this.events.publish(new Arrived(input.name));
    return `announced ${input.name}`;
  }
}

// The greeter notes each greeting in a use case of its own, as a line of its map reacts to Greeted: the note publishes Noted, its own
// event too, which the map may share.
class Noted extends DomainEvent { constructor(readonly name: string) { super(); } }
class Note { constructor(readonly name: string, readonly eventId: string) {} }
class NoteHandler {
  constructor(private readonly notes: Notes, private readonly events: EventPublisher<Noted>) {}
  execute(input: Note): string {
    this.notes.push(`${input.name}#${input.eventId}`);
    this.events.publish(new Noted(input.name));
    return "noted";
  }
}
const notes = (event: Greeted, { eventId }: Envelope) => [new Note(event.name, eventId)];

// Greeted is an event of the greeter, which its context map shares as Arrived, an event of the context shared, that the memory hears.
const modules = (): BackendModules => ({
  definitions: [
    ["src/backend/greeter/di.ts", container => {
      container.setValue(Greeting, "Hello");
      container.setLazy(Notes, () => []);
    }],
    ["src/backend/memory/di.ts", container => { container.setLazy(Memory, () => []); }]
  ],
  contexts: {
    greeter: { useCases: [{ input: Greet, handler: GreetHandler }], controllers: [GreetController], map: [share(Greeted, event => [new Arrived(event.name)])], answers: [] },
    memory: { useCases: [{ input: Remember, handler: RememberHandler }], controllers: [], map: [when(Arrived, event => [new Remember(event.name)])], answers: [] }
  }
});
const withMaps = (maps: { greeter?: Context["map"]; memory?: Context["map"] }): BackendModules => {
  const { definitions, contexts } = modules();
  return { definitions, contexts: { greeter: { ...contexts.greeter, map: maps.greeter ?? contexts.greeter.map }, memory: { ...contexts.memory, map: maps.memory ?? contexts.memory.map } } };
};
const noting = (map: Context["map"]): BackendModules => {
  const { definitions, contexts } = modules();
  return { definitions, contexts: { ...contexts, greeter: { ...contexts.greeter, useCases: [...contexts.greeter.useCases, { input: Note, handler: NoteHandler }], map } } };
};
/** The greeter notes each greeting, and shares each note as an arrival, which the memory remembers. */
const chain = () => noting([react(Greeted, notes), share(Noted, event => [new Arrived(`${event.name} noted`)])]);
/** The controllers that each context adds to its own, and the handler that remembers. */
const withControllers = ({ greeter = [], memory = [] }: { greeter?: Context["controllers"]; memory?: Context["controllers"] }, handler: Handler = RememberHandler): BackendModules => {
  const { definitions, contexts } = modules();
  return {
    definitions,
    contexts: {
      greeter: { ...contexts.greeter, controllers: [...contexts.greeter.controllers, ...greeter] },
      memory: { ...contexts.memory, useCases: [{ input: Remember, handler }], controllers: memory }
    }
  };
};
const withTimers = (controllers: Context["controllers"], handler?: Handler): BackendModules => withControllers({ memory: controllers }, handler);

// The greeter greets with the title that the variable TITLE gives, and says "Hi" in the environment dev.
const titled = (): BackendModules => ({
  definitions: [["src/backend/greeter/di.ts", container => {
    container.setLazy(Greeting, given => `Hello ${given.env("TITLE")}`);
    container.inEnvironment("dev", inside => { inside.setLazy(Greeting, given => `Hi ${given.env("TITLE")}`); });
  }]],
  contexts: modules().contexts
});

/** The modules, with a box that the container makes, and that tells the log when the container releases it. */
const boxed = (given: BackendModules, log: string[]): BackendModules => ({
  ...given,
  definitions: [...given.definitions, ["src/backend/box/di.ts", container => {
    container.setLazy(Box, () => ({ [Symbol.asyncDispose]: async () => { log.push("box released"); } }));
  }]]
});

// Two contexts whose handlers need the same class, which no entry gives.
class Chest { readonly coins: string[] = []; }
class Store { constructor(readonly coin: string) {} }
class StoreHandler {
  constructor(private readonly chest: Chest) {}
  execute(input: Store): string {
    this.chest.coins.push(input.coin);
    return "stored";
  }
}
class Count {}
class CountHandler {
  constructor(private readonly chest: Chest) {}
  execute(_input: Count): number { return this.chest.coins.length; }
}

// The event controllers of the greeter: one writes each greeting to the room "greetings", one fails.
class GreetEventController extends EventController {
  protected readonly listens = [on(Greeted, event => { this.rooms.to("greetings").emit("greeted", { name: event.name }); })];
}
class BrokenEventController extends EventController {
  protected readonly listens = [on(Greeted, event => { throw new Error(`no room for ${event.name}`); })];
}
class LitEventController extends EventController {
  constructor(rooms: Rooms, readonly lamp: Lamp) { super(rooms); }
  protected readonly listens = [];
}
/** A client in a room of the backend, on an open socket: what its socket wrote, in order, and how it closed. */
const clientOf = (backend: Backend, room: string, written: string[] = []) => {
  const request = new Request(new globalThis.Request("http://localhost/"));
  const rooms = backend.get(Rooms);
  rooms.join(request, room);
  rooms.open(request, { send: text => { written.push(text); }, close: (code, reason) => { written.push(`closed ${code}: ${reason}`); } });
  return written;
};

// The timers of the memory: at each turn, each one remembers its name.
class RememberTickController extends TimerController<Remember> {
  readonly every: number = 1000;
  protected toDto(): Remember { return new Remember("tick"); }
}
class RememberTockController extends TimerController<Remember> {
  readonly every = 250;
  protected toDto(): Remember { return new Remember("tock"); }
}
class BrokenTimerController extends TimerController<Remember> {
  readonly every = Number.NaN;
  protected toDto(): Remember { return new Remember("never"); }
}
class CountedTickController extends TimerController<Remember> {
  readonly every = 1000;
  turns = 0;
  protected toDto(): Remember {
    this.turns++;
    return new Remember("tick");
  }
}
// The starts: the greeter greets the world, and the memory remembers the start, once, when the backend starts.
class GreetWorldStartController extends StartController<Greet> {
  protected toDto(): Greet { return new Greet("world"); }
}
class RememberStartController extends StartController<Remember> {
  protected toDto(): Remember { return new Remember("start"); }
}
/** Ends the work of the slow handler: the test lets it end. */
let finishWork: () => void = () => {};
class SlowRememberHandler {
  constructor(private readonly memory: Memory) {}
  async execute(input: Remember): Promise<string> {
    this.memory.push(`${input.name} started`);
    await new Promise<void>(resolve => { finishWork = resolve; });
    this.memory.push(`${input.name} done`);
    return "remembered";
  }
}
/** Tells the test that the endless handler got an input: the test waits for it, not for a time. */
let received: () => void = () => {};
class EndlessRememberHandler {
  execute(_input: Remember): Promise<never> {
    received();
    return new Promise<never>(() => {});
  }
}
class FailingRememberHandler {
  execute(input: Remember): string { throw new Error(`cannot remember ${input.name}`); }
}
/** A clock that the test turns: each timer, with its rhythm, and how many times it was cancelled. */
function testClock() {
  const timers: { every: number; turn: () => void; cancelled: number }[] = [];
  const schedule: Schedule = (every, turn) => {
    const timer = { every, turn, cancelled: 0 };
    timers.push(timer);
    return () => { timer.cancelled++; };
  };
  return { timers, schedule };
}

beforeEach(() => { built.length = 0; });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("a backend built in one container, from the di.ts of its contexts", () => {
  test.for([{}, { ENVIRONMENT: "" }])("starts in an environment: without the variable ENVIRONMENT (%j), it is refused, with what to give", variables => {
    expect(() => createBackend(modules(), { variables }))
      .toThrow("The backend starts in an environment, but the variable ENVIRONMENT is not set: give the file of variables of the environment (--env .infra/prod.env), or the variable itself. The tests read .infra/test.env.");
  });

  test("runs the di.ts of each context when it is created, in the order given, in one container: an entry of a context reads those of shared", () => {
    const ran: string[] = [];
    const backend = createBackend({
      definitions: [
        ["src/backend/shared/di.ts", container => {
          ran.push("shared");
          container.setValue(Greeting, "Hello");
        }],
        ["src/backend/memory/di.ts", container => {
          ran.push("memory");
          container.setLazy(Memory, given => [given.get(Greeting)]);
        }]
      ],
      contexts: {}
    });
    expect(ran).toEqual(["shared", "memory"]);
    expect(backend.get(Memory)).toEqual(["Hello"]);
  });

  test("refuses a key that two di.ts define, and names the key and both files", () => {
    expect(() => createBackend({
      definitions: [
        ["src/backend/shared/di.ts", container => { container.setValue(Greeting, "Hello"); }],
        ["src/backend/greeter/di.ts", container => { container.setValue(Greeting, "Hi"); }]
      ],
      contexts: {}
    })).toThrow("Greeting is defined by src/backend/shared/di.ts and by src/backend/greeter/di.ts: one di.ts defines a key. Keep its entry in one of them: in the di.ts of shared for a key that the contexts share.");
  });

  test("defines the entries of the environment that the variable ENVIRONMENT names, and gives its variables to the entries that read them", async () => {
    expect(await createBackend(titled(), { variables: { ENVIRONMENT: "prod", TITLE: "Dr" } }).send(new Greet("Ada"))).toBe("Hello Dr Ada");
    expect(await createBackend(titled(), { variables: { ENVIRONMENT: "dev", TITLE: "Prof" } }).send(new Greet("Ada"))).toBe("Hi Prof Ada");
  });

  test("without variables given, reads those of the process", async () => {
    vi.stubEnv("ENVIRONMENT", "dev");
    vi.stubEnv("TITLE", "Dr");
    expect(await createBackend(titled()).send(new Greet("Ada"))).toBe("Hi Dr Ada");
  });

  test("builds nothing when it is created: a handler is built at its first input, then serves every input; an entry is made when something needs it, once", async () => {
    let made = 0;
    const memory = (): Memory => { made++; return []; };
    const { definitions: [greeter], contexts } = modules();
    const backend = createBackend({ definitions: [greeter, ["src/backend/memory/di.ts", container => { container.setLazy(Memory, memory); }]], contexts });
    expect(built).toEqual([]);
    expect(made).toBe(0);

    await backend.send(new Greet("Ada"));
    await backend.send(new Greet("Bob"));
    await backend.settled();

    expect(built).toEqual(["GreetHandler"]);
    expect(made).toBe(1);
    expect(backend.get(Memory)).toEqual(["Ada", "Bob"]);
  });

  test("an entry or a variable that is absent shows at the first use that needs it, not when the backend is created", async () => {
    const { definitions: [greeter], contexts } = modules();
    await expect(createBackend({ definitions: [greeter], contexts }).send(new Remember("Ada")))
      .rejects.toThrow("Nothing defines RememberHandler → Memory: define it in the di.ts of its context, with container.setAlias, setLazy, setDynamic or setValue");
    await expect(createBackend(titled(), { variables: { ENVIRONMENT: "prod" } }).send(new Greet("Ada")))
      .rejects.toThrow("The variable TITLE is not set: give it in the file of variables of the environment, or in the environment itself");
  });

  test("sends an input to its handler, whose events reach the other contexts without making it wait", async () => {
    const backend = createBackend(modules());
    expect(await backend.send(new Greet("Ada"))).toBe("Hello Ada");
    expect(backend.get(Memory)).toEqual([]);
    await backend.settled();
    expect(backend.get(Memory)).toEqual(["Ada"]);
  });

  test("refuses an input that no handler takes, and tells where to write the handler", async () => {
    await expect(createBackend(modules()).send(new Unknown())).rejects.toThrow(
      "No handler takes Unknown: write one next to its DTO, in <use-case>.handler.ts, with execute(input: Unknown)"
    );
  });

  test("builds a class that no entry gives once for the backend: the handlers of every context share it", async () => {
    const backend = createBackend({
      definitions: [],
      contexts: {
        bank: { useCases: [{ input: Store, handler: StoreHandler }], controllers: [], map: [], answers: [] },
        audit: { useCases: [{ input: Count, handler: CountHandler }], controllers: [], map: [], answers: [] }
      }
    });
    await backend.send(new Store("gold"));
    expect(await backend.send(new Count())).toBe(1);
    expect(backend.get(Chest).coins).toEqual(["gold"]);
  });

  test("gives a controller, which it builds once: one controller serves every request", async () => {
    const backend = createBackend(modules());
    const controller = backend.controller(GreetController);
    expect(await (await controller.handle(new globalThis.Request("http://localhost/?name=Bob"))).text()).toBe("Hello Bob");
    expect(backend.controller(GreetController)).toBe(controller);
  });

  describe("the error responses of the contexts", () => {
    class Unwelcome extends Error {}
    class Forgotten extends Error {}
    class RememberController extends Controller<Remember, string> {
      protected toDto(request: Request): Remember { return new Remember(new URL(request.url).searchParams.get("name") ?? ""); }
      protected toResponse(output: string): Response { return new Response(output); }
    }
    /** The greeter answers Unwelcome, and the memory, with a controller of its own, answers Forgotten. */
    const answering = (): BackendModules => {
      const { definitions, contexts } = modules();
      return {
        definitions,
        contexts: {
          greeter: { ...contexts.greeter, answers: [answer(Unwelcome, () => new Response("unwelcome", { status: 403 }))] },
          memory: { ...contexts.memory, controllers: [RememberController], answers: [answer(Forgotten, () => new Response("forgotten", { status: 410 }))] }
        }
      };
    };
    const ask = () => new globalThis.Request("http://localhost/?name=Bob");

    test("gives each controller the lines of its own context, never those of another", async () => {
      const backend = createBackend(answering(), { reportError: () => {} });
      const bus = new FakeMessageBus();
      for (const failure of [new Unwelcome(), new Forgotten()]) {
        for (const dto of [new Greet("Bob"), new Remember("Bob")]) {
          bus.expect(dto);
          bus.failTheLast(failure);
        }
      }
      backend.use(MessageBus, bus);
      const statuses = async () => [(await backend.controller(GreetController).handle(ask())).status, (await backend.controller(RememberController).handle(ask())).status];

      expect(await statuses()).toEqual([403, 500]);
      expect(await statuses()).toEqual([500, 410]);
    });

    test("a controller that no context lists gets no line: CAITS answers its errors", async () => {
      class StrayController extends GreetController {}
      const reported: unknown[] = [];
      const backend = createBackend(answering(), { reportError: error => { reported.push(error); } });
      const bus = new FakeMessageBus();
      bus.expect(new Greet("Bob"));
      bus.failTheLast(new Unwelcome("go away"));
      backend.use(MessageBus, bus);

      expect((await backend.controller(StrayController).handle(ask())).status).toBe(500);
      expect(reported).toEqual([new Unwelcome("go away")]);
    });
  });

  test("defines what the kernel gives: the function that reports the failures, the message bus and the publisher of the events", async () => {
    const reportError = () => {};
    const backend = createBackend(modules(), { reportError });
    const told: unknown[] = [];
    backend.subscribeToContexts(event => told.push(event));

    expect(backend.get(ReportError)).toBe(reportError);
    expect(await backend.get(MessageBus).send(new Greet("Ada"))).toBe("Hello Ada");
    backend.get(EventPublisher).publish(new Greeted("Bob"));
    expect(told).toEqual([new Greeted("Ada"), new Greeted("Bob")]);
  });

  test("defines the rooms of the backend, which report a write that fails as the backend does", () => {
    const reported: unknown[] = [];
    const backend = createBackend(modules(), { reportError: error => { reported.push(error); } });
    const request = new Request(new globalThis.Request("http://localhost/"));
    const rooms = backend.get(Rooms);
    rooms.join(request, "greetings");
    rooms.open(request, { send: () => { throw new Error("socket down"); }, close: () => {} });

    rooms.to("greetings").emit("greeted", { name: "Ada" });

    expect(reported).toEqual([new Error("socket down")]);
  });

  test("an entry of a di.ts replaces the one that the kernel gives for its key: the controllers send to the message bus of the di.ts", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Greet("Bob"));
    bus.replyToTheLast("recorded");
    const { definitions, contexts } = modules();
    const backend = createBackend({ definitions: [...definitions, ["src/backend/shared/di.ts", container => { container.setValue(MessageBus, bus); }]], contexts });

    const response = await backend.controller(GreetController).handle(new globalThis.Request("http://localhost/?name=Bob"));

    expect(await response.text()).toBe("recorded");
    bus.verify();
  });

  test("a test reads what a key stands for, and gives the dependency that the backend uses from now on, before the backend uses its own", async () => {
    const backend = createBackend(modules());
    const kept: string[] = [];
    expect(backend.use(Memory, kept)).toBe(kept);
    backend.use(Greeting, "Hi");

    expect(await backend.send(new Greet("Bob"))).toBe("Hi Bob");
    await backend.settled();

    expect(backend.get(Memory)).toBe(kept);
    expect(kept).toEqual(["Bob"]);
    expect(() => backend.use(Greeting, "Hey"))
      .toThrow("Greeting is used already, and what the container built keeps it. Replace a dependency at the start of the test, before the app uses it; or keep the fake that the test gave, and change it.");
  });

  test("publishes an event of shared on the shared bus, in a new envelope: the contexts that hear it react", async () => {
    const backend = createBackend(modules(), { nextEventId: () => "e1" });
    const seen: unknown[] = [];
    backend.subscribe(published => seen.push(published));

    backend.publish(new Arrived("Ada"));
    await backend.settled();

    expect(seen).toEqual([{ event: new Arrived("Ada"), envelope: { eventId: "e1" } }]);
    expect(backend.get(Memory)).toEqual(["Ada"]);
  });

  test("delivers an event of shared again, in its first envelope", async () => {
    const backend = createBackend(modules(), { nextEventId: () => "e1" });
    const seen: unknown[] = [];
    backend.subscribe(published => seen.push(published));

    backend.redeliver({ event: new Arrived("Ada"), envelope: { eventId: "e7" } });
    await backend.settled();

    expect(seen).toEqual([{ event: new Arrived("Ada"), envelope: { eventId: "e7" } }]);
    expect(backend.get(Memory)).toEqual(["Ada"]);
  });

  test("lets a test watch the shared bus until it stops", async () => {
    const backend = createBackend(modules(), { nextEventId: () => "e1" });
    const seen: unknown[] = [];
    const stop = backend.subscribe(published => seen.push(published));

    stop();
    backend.publish(new Arrived("Bob"));
    await backend.settled();

    expect(seen).toEqual([]);
    expect(backend.get(Memory)).toEqual(["Bob"]);
  });

  test("by default, gives each event a random id", async () => {
    const backend = createBackend(modules());
    const seen: string[] = [];
    backend.subscribe(({ envelope }) => seen.push(envelope.eventId));

    await backend.send(new Greet("Ada"));
    await backend.settled();

    expect(seen).toEqual([expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)]);
  });

  test("by default, writes the failures to the console: the sender still gets its answer", async () => {
    const console = vi.spyOn(globalThis.console, "error").mockImplementation(() => undefined);
    const backend = createBackend(withControllers({}, FailingRememberHandler));

    expect(await backend.send(new Greet("Ada"))).toBe("Hello Ada");
    await backend.settled();

    expect(console.mock.calls).toEqual([[new Error("cannot remember Ada")]]);
  });
});

describe("the context maps of the backend", () => {
  test("a handler publishes an event of its context: who watches the contexts gets it, then the lines that share it give events of shared, which go on the shared bus", async () => {
    const ids = ["e1", "e2"];
    const backend = createBackend(modules(), { nextEventId: () => ids.shift() ?? "none" });
    const seen: unknown[] = [];
    backend.subscribeToContexts(event => seen.push(event));
    backend.subscribe(published => seen.push(published));

    await backend.send(new Greet("Ada"));

    expect(seen).toEqual([new Greeted("Ada"), { event: new Arrived("Ada"), envelope: { eventId: "e1" } }]);
  });

  test("an event that no line of a context map names goes on no bus: it takes no id, and no context hears it", async () => {
    let idsGiven = 0;
    const nextEventId = () => { idsGiven++; return "e1"; };
    const backend = createBackend(withMaps({ greeter: [] }), { nextEventId });
    const seen: unknown[] = [];
    backend.subscribe(published => seen.push(published));

    await backend.send(new Greet("Ada"));
    await backend.settled();

    expect(idsGiven).toBe(0);
    expect(seen).toEqual([]);
    expect(backend.get(Memory)).toEqual([]);
  });

  test("a test watches the events of the contexts until it stops", async () => {
    const backend = createBackend(modules());
    const told: unknown[] = [];
    const stop = backend.subscribeToContexts(event => told.push(event));

    await backend.send(new Greet("Ada"));
    stop();
    await backend.send(new Greet("Bob"));

    expect(told).toEqual([new Greeted("Ada")]);
  });

  test("the handlers of the context shared publish its events: an event that a line hears goes on the shared bus itself", async () => {
    const { definitions, contexts } = modules();
    const backend = createBackend({ definitions, contexts: { ...contexts, shared: { useCases: [{ input: Announce, handler: AnnounceHandler }], controllers: [], map: [], answers: [] } } }, { nextEventId: () => "e1" });
    const seen: unknown[] = [];
    backend.subscribe(published => seen.push(published));

    expect(await backend.send(new Announce("Ada"))).toBe("announced Ada");
    await backend.settled();

    expect(seen).toEqual([{ event: new Arrived("Ada"), envelope: { eventId: "e1" } }]);
    expect(backend.get(Memory)).toEqual(["Ada"]);
  });

  test("a line that shares hears nothing on the shared bus", async () => {
    const reported: unknown[] = [];
    const backend = createBackend(withMaps({ memory: [share(Arrived, () => [new Greeted("nobody")])] }), { reportError: error => { reported.push(error); } });
    const seen: unknown[] = [];
    backend.subscribe(({ event }) => seen.push(event));

    backend.publish(new Arrived("Ada"));
    await backend.settled();

    expect(seen).toEqual([new Arrived("Ada")]);
    expect(backend.get(Memory)).toEqual([]);
    expect(reported).toEqual([]);
  });

  test("a line that shares and fails is reported: the handler still answers, and nothing is shared", async () => {
    const reported: unknown[] = [];
    const backend = createBackend(withMaps({ greeter: [share(Greeted, () => { throw new Error("map down"); })] }), { reportError: error => { reported.push(error); } });
    const seen: unknown[] = [];
    backend.subscribe(published => seen.push(published));

    expect(await backend.send(new Greet("Ada"))).toBe("Hello Ada");

    expect(reported).toEqual([new Error("map down")]);
    expect(seen).toEqual([]);
  });

  test("a line that reacts to an event sends its inputs later, with the id that the bus of the contexts gave the event, and the event never goes on the shared bus", async () => {
    const ids = ["e1", "e2"];
    const backend = createBackend(noting([react(Greeted, notes), share(Greeted, event => [new Arrived(event.name)])]), { nextEventId: () => ids.shift() ?? "none" });
    const seen: unknown[] = [];
    backend.subscribe(published => seen.push(published));
    const noted = backend.get(Notes);

    expect(await backend.send(new Greet("Ada"))).toBe("Hello Ada");
    expect(noted).toEqual([]);
    await backend.settled();

    expect(noted).toEqual(["Ada#e1"]);
    expect(seen).toEqual([{ event: new Arrived("Ada"), envelope: { eventId: "e2" } }]);
    expect(backend.get(Memory)).toEqual(["Ada"]);
  });

  test("an event that no line reacts to stays off the bus of the contexts: it takes no id", async () => {
    const ids = ["e1", "e2"];
    const backend = createBackend(noting([react(Noted, () => [new Note("never", "")]), share(Greeted, event => [new Arrived(event.name)])]), { nextEventId: () => ids.shift() ?? "none" });
    const seen: string[] = [];
    backend.subscribe(({ envelope }) => seen.push(envelope.eventId));

    await backend.send(new Greet("Ada"));
    await backend.settled();

    expect(seen).toEqual(["e1"]);
    expect(backend.get(Notes)).toEqual([]);
  });

  test("a line that hears gives only the inputs of its own context: one that gives the input of another context is reported, and sends nothing", async () => {
    const reported: unknown[] = [];
    const backend = createBackend(withMaps({ memory: [when(Arrived, event => [new Greet(event.name)])] }), { reportError: error => { reported.push(error); } });
    const arrived: string[] = [];
    backend.subscribe(({ event }) => arrived.push((event as Arrived).name));

    await backend.send(new Greet("Ada"));
    await backend.settled();

    expect(arrived).toEqual(["Ada"]);
    expect(reported).toEqual([new Error("the context map of memory gives Greet, an input of another context: a context map gives the inputs of its own context")]);
  });

  test("a line that reacts gives only the inputs of its own context: one that gives the input of another context is reported, and sends nothing", async () => {
    const reported: unknown[] = [];
    const backend = createBackend(noting([react(Greeted, event => [new Remember(event.name)])]), { reportError: error => { reported.push(error); } });

    await backend.send(new Greet("Ada"));
    await backend.settled();

    expect(backend.get(Memory)).toEqual([]);
    expect(reported).toEqual([new Error("the context map of greeter gives Remember, an input of another context: a context map gives the inputs of its own context")]);
  });

  test("a line that gives an input that no handler takes is reported, with where to write the handler, and sends nothing: not its other inputs either", async () => {
    const reported: unknown[] = [];
    const backend = createBackend(withMaps({ memory: [when(Arrived, event => [new Remember(event.name), new Unknown()])] }), { reportError: error => { reported.push(error); } });

    await backend.send(new Greet("Ada"));
    await backend.settled();

    expect(backend.get(Memory)).toEqual([]);
    expect(reported).toEqual([new UnknownInputError("Unknown")]);
    expect((reported[0] as Error).message).toBe("No handler takes Unknown: write one next to its DTO, in <use-case>.handler.ts, with execute(input: Unknown)");
  });

  test("a line that reacts and fails is reported: the handler still answers, and the event is still shared", async () => {
    const reported: unknown[] = [];
    const backend = createBackend(noting([react(Greeted, () => { throw new Error("reaction down"); }), share(Greeted, event => [new Arrived(event.name)])]), { reportError: error => { reported.push(error); } });

    expect(await backend.send(new Greet("Ada"))).toBe("Hello Ada");
    await backend.settled();

    expect(reported).toEqual([new Error("reaction down")]);
    expect(backend.get(Memory)).toEqual(["Ada"]);
  });

  test("the backend settles once the reactions of the contexts and every event that they led to, on every bus, are carried", async () => {
    const backend = createBackend(chain(), { nextEventId: () => "e1" });
    await backend.send(new Greet("Ada"));

    await backend.settled();

    expect([backend.get(Notes), backend.get(Memory)]).toEqual([["Ada#e1"], ["Ada noted"]]);
  });
});

describe("a backend that starts", () => {
  test("builds the event controllers, which hear from then on each event that a handler publishes, and write to the rooms of the backend", async () => {
    const backend = createBackend(withControllers({ greeter: [GreetEventController] }));
    const written = clientOf(backend, "greetings");

    await backend.send(new Greet("Ada"));
    backend.start();
    await backend.send(new Greet("Bob"));

    expect(written).toEqual(['{"event":"greeted","data":{"name":"Bob"}}']);
  });

  test("gives each event controller the error responses of its context: a room ends with the problem of an error, as the controllers of the context answer it", async () => {
    class Unwelcome extends Error {}
    class RefusedEventController extends EventController {
      protected readonly listens = [on(Greeted, event => { this.rooms.to("greetings").end("problem", this.problemOf(new Unwelcome(`not ${event.name}`))); })];
    }
    const { definitions, contexts } = withControllers({ greeter: [RefusedEventController] });
    const answers = [answer(Unwelcome, error => problem(403, "unwelcome", "Unwelcome", error.message))];
    const backend = createBackend({ definitions, contexts: { ...contexts, greeter: { ...contexts.greeter, answers } } }, { reportError: () => {} });
    const written = clientOf(backend, "greetings");
    backend.start();

    await backend.send(new Greet("Ada"));

    expect(written).toEqual(['{"event":"problem","data":{"type":"urn:caits:problem:unwelcome","title":"Unwelcome","status":403,"detail":"not Ada"}}']);
  });

  test("a line of an event controller that fails is reported: the handler still answers, and the other event controllers hear the event", async () => {
    const reported: unknown[] = [];
    const backend = createBackend(withControllers({ greeter: [BrokenEventController, GreetEventController] }), { reportError: error => { reported.push(error); } });
    const written = clientOf(backend, "greetings");
    backend.start();

    expect(await backend.send(new Greet("Ada"))).toBe("Hello Ada");

    expect(reported).toEqual([new Error("no room for Ada")]);
    expect(written).toEqual(['{"event":"greeted","data":{"name":"Ada"}}']);
  });

  test("an entry that an event controller needs and that nothing defines shows now, not when the backend is created", () => {
    const backend = createBackend(withControllers({ greeter: [LitEventController] }));
    expect(() => { backend.start(); })
      .toThrow("Nothing defines LitEventController → Lamp: define it in the di.ts of its context, with container.setAlias, setLazy, setDynamic or setValue");
  });

  test("runs a first turn of each timer controller at once, then one at each turn of its clock, which gets its rhythm", async () => {
    const clock = testClock();
    const backend = createBackend(withTimers([RememberTickController, RememberTockController]), { schedule: clock.schedule });
    const memory = backend.get(Memory);

    backend.start();
    expect(clock.timers.map(({ every }) => every)).toEqual([1000, 250]);
    await flushPromises();
    expect(memory).toEqual(["tick", "tock"]);

    clock.timers[1].turn();
    await flushPromises();
    clock.timers[0].turn();
    await flushPromises();
    expect(memory).toEqual(["tick", "tock", "tock", "tick"]);
  });

  test("keeps one timer controller: each turn is a turn of the controller that the backend gives", async () => {
    const clock = testClock();
    const backend = createBackend(withTimers([CountedTickController]), { schedule: clock.schedule });
    const timer = backend.controller(CountedTickController);

    backend.start();
    await flushPromises();
    clock.timers[0].turn();
    await flushPromises();

    expect(timer.turns).toBe(2);
  });

  test("a turn that comes while the last one runs is skipped: the next one runs once the last one ended", async () => {
    const clock = testClock();
    const backend = createBackend(withTimers([RememberTickController], SlowRememberHandler), { schedule: clock.schedule });
    const memory = backend.get(Memory);
    backend.start();
    await flushPromises();

    clock.timers[0].turn();
    await flushPromises();
    expect(memory).toEqual(["tick started"]);

    finishWork();
    await flushPromises();
    clock.timers[0].turn();
    await flushPromises();
    expect(memory).toEqual(["tick started", "tick done", "tick started"]);
  });

  test("a turn that fails is reported as the backend reports: the next turn comes anyway", async () => {
    const reported: unknown[] = [];
    const clock = testClock();
    const backend = createBackend(withTimers([RememberTickController], FailingRememberHandler), { schedule: clock.schedule, reportError: error => { reported.push(error); } });

    backend.start();
    await flushPromises();
    clock.timers[0].turn();
    await flushPromises();

    expect(reported).toEqual([new Error("cannot remember tick"), new Error("cannot remember tick")]);
  });

  test("a second start starts nothing more: each timer runs once, and each event controller hears an event once", async () => {
    const clock = testClock();
    const backend = createBackend(withControllers({ greeter: [GreetEventController], memory: [RememberTickController] }), { schedule: clock.schedule });
    const written = clientOf(backend, "greetings");

    backend.start();
    backend.start();
    await backend.send(new Greet("Ada"));

    expect(clock.timers).toHaveLength(1);
    expect(written).toEqual(['{"event":"greeted","data":{"name":"Ada"}}']);
  });

  test("a timer whose rhythm is not a number is refused: no timer runs, no event controller hears, and the next start refuses it again", async () => {
    const clock = testClock();
    const backend = createBackend(withControllers({ greeter: [GreetEventController], memory: [RememberTickController, BrokenTimerController] }), { schedule: clock.schedule });
    const written = clientOf(backend, "greetings");
    const refusal = "BrokenTimerController runs every NaN ms, but its every is a number of milliseconds above 0, up to 2147483647 (24 days): Node runs a longer one every millisecond";

    expect(() => { backend.start(); }).toThrow(refusal);
    expect(() => { backend.start(); }).toThrow(refusal);
    await backend.send(new Greet("Ada"));

    expect(clock.timers).toEqual([]);
    expect(written).toEqual([]);
  });

  test("the rhythm of a timer is above 0, up to 2^31 - 1 milliseconds", () => {
    const startEvery = (every: number) => () => {
      createBackend(withTimers([class EveryTimerController extends RememberTickController { override readonly every = every; }]), { schedule: testClock().schedule }).start();
    };
    expect(startEvery(0)).toThrow("EveryTimerController runs every 0 ms, but its every is a number of milliseconds above 0, up to 2147483647 (24 days)");
    expect(startEvery(-1)).toThrow("EveryTimerController runs every -1 ms");
    expect(startEvery(2 ** 31)).toThrow("EveryTimerController runs every 2147483648 ms");
    expect(startEvery(1)).not.toThrow();
    expect(startEvery(2 ** 31 - 1)).not.toThrow();
  });

  test("sends the DTO of each start controller once, when the backend starts: the event controllers already hear what its handler publishes", async () => {
    const backend = createBackend(withControllers({ greeter: [GreetWorldStartController, GreetEventController] }));
    const written = clientOf(backend, "greetings");

    backend.start();
    backend.start();
    await flushPromises();

    expect(written).toEqual(['{"event":"greeted","data":{"name":"world"}}']);
  });

  test("a start that fails is reported as the backend reports: the backend starts anyway, with its timers", async () => {
    const reported: unknown[] = [];
    const clock = testClock();
    const backend = createBackend(withTimers([RememberStartController, RememberTickController], FailingRememberHandler), { schedule: clock.schedule, reportError: error => { reported.push(error); } });

    backend.start();
    await flushPromises();

    expect(reported).toEqual([new Error("cannot remember start"), new Error("cannot remember tick")]);
  });

  test("a timer that the backend refuses leaves no start sending its DTO", async () => {
    const backend = createBackend(withTimers([RememberStartController, BrokenTimerController]), { schedule: testClock().schedule });
    const memory = backend.get(Memory);

    expect(() => { backend.start(); }).toThrow("BrokenTimerController runs every NaN ms");
    await flushPromises();

    expect(memory).toEqual([]);
  });

  test("without a clock, the timers of Node run the turns, until the backend stops", async () => {
    vi.useFakeTimers();
    try {
      const backend = createBackend(withTimers([RememberTickController]));
      const memory = backend.get(Memory);
      backend.start();
      await vi.advanceTimersByTimeAsync(2500);
      await backend.stop();
      await vi.advanceTimersByTimeAsync(5000);
      // The first turn at once, then one at 1 s and one at 2 s.
      expect(memory).toEqual(["tick", "tick", "tick"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a backend that stops", () => {
  test("waits for the reactions of the contexts and every event that they led to, on every bus", async () => {
    const backend = createBackend(chain(), { nextEventId: () => "e1" });
    const [noted, remembered] = [backend.get(Notes), backend.get(Memory)];
    await backend.send(new Greet("Bob"));

    await backend.stop();

    expect([noted, remembered]).toEqual([["Bob#e1"], ["Bob noted"]]);
  });

  test("ends the rooms, then cancels the timers, before it waits for anything: a stream has no end, and would hold the requests that the server waits for", async () => {
    const log: string[] = [];
    const backend = createBackend(withTimers([RememberTickController]), { schedule: () => () => { log.push("timer cancelled"); } });
    clientOf(backend, "greetings", log);
    backend.start();
    let requestsEnd: () => void = () => {};

    const stopping = backend.stop(new Promise<void>(resolve => { requestsEnd = resolve; }));

    expect(log).toEqual(["closed 1001: The server stops", "timer cancelled"]);
    requestsEnd();
    await stopping;
  });

  test("waits for the turns that run, then releases what the container built", async () => {
    const log: string[] = [];
    const clock = testClock();
    const backend = createBackend(boxed(withTimers([RememberTickController], SlowRememberHandler), log), { schedule: clock.schedule });
    backend.use(Memory, log);
    backend.get(Box);
    backend.start();
    await flushPromises();

    let stopped = false;
    const stopping = backend.stop().then(() => { stopped = true; });
    await flushPromises();
    expect([clock.timers[0].cancelled, stopped, log]).toEqual([1, false, ["tick started"]]);
    finishWork();
    await stopping;

    expect(log).toEqual(["tick started", "tick done", "box released"]);
  });

  test("waits for the requests that the server still serves, then for the reactions to the events that they published, before it releases", async () => {
    const log: string[] = [];
    const backend = createBackend(boxed(modules(), log));
    backend.use(Memory, log);
    backend.get(Box);
    let requestsEnd: () => void = () => {};

    let stopped = false;
    const stopping = backend.stop(new Promise<void>(resolve => { requestsEnd = resolve; })).then(() => { stopped = true; });
    await flushPromises();
    expect([stopped, log]).toEqual([false, []]);
    await backend.send(new Greet("Ada"));
    requestsEnd();
    await stopping;

    expect(log).toEqual(["Ada", "box released"]);
  });

  test("waits for the starts that run, then releases what the container built", async () => {
    const log: string[] = [];
    const backend = createBackend(boxed(withTimers([RememberStartController], SlowRememberHandler), log));
    backend.use(Memory, log);
    backend.get(Box);
    backend.start();
    await flushPromises();

    let stopped = false;
    const stopping = backend.stop().then(() => { stopped = true; });
    await flushPromises();
    expect([stopped, log]).toEqual([false, ["start started"]]);
    finishWork();
    await stopping;

    expect(log).toEqual(["start started", "start done", "box released"]);
  });

  test("a second stop cancels no timer and releases nothing again", async () => {
    const log: string[] = [];
    const clock = testClock();
    const backend = createBackend(boxed(withTimers([RememberTickController]), log), { schedule: clock.schedule });
    backend.get(Box);
    backend.start();

    await backend.stop();
    await backend.stop();

    expect(clock.timers[0].cancelled).toBe(1);
    expect(log).toEqual(["box released"]);
  });

  test("a client that comes once the backend stopped leaves at once: the rooms stay ended", async () => {
    const backend = createBackend(modules());
    await backend.stop();
    expect(clientOf(backend, "greetings")).toEqual(["closed 1001: The server stops"]);
  });

  test("with a grace, waits as long as the grace lasts: a backend whose turns end before stops then, and reports nothing", async () => {
    const log: string[] = [];
    const reported: unknown[] = [];
    const clock = testClock();
    const backend = createBackend(boxed(withTimers([RememberTickController], SlowRememberHandler), log), { schedule: clock.schedule, reportError: error => { reported.push(error); } });
    backend.get(Box);
    backend.start();
    await flushPromises();

    let stopped = false;
    const stopping = backend.stop(Promise.resolve(), new AbortController().signal).then(() => { stopped = true; });
    await flushPromises();
    expect([stopped, log]).toEqual([false, []]);
    finishWork();
    await stopping;

    expect(log).toEqual(["box released"]);
    expect(reported).toEqual([]);
  });

  test.for<[string, Handler, unknown[]]>([
    ["with an output", RememberHandler, []],
    ["with a failure", FailingRememberHandler, [new Error("cannot remember Ada")]]
  ])("a reaction that ended %s before the backend stops is not one that still runs: the stop reports nothing more", async ([, handler, failures]) => {
    const reported: unknown[] = [];
    const backend = createBackend(withControllers({}, handler), { reportError: error => { reported.push(error); } });
    await backend.send(new Greet("Ada"));
    await backend.settled();

    await backend.stop(Promise.resolve(), new AbortController().signal);

    expect(reported).toEqual(failures);
  });

  test("once the grace ends, reports the starts, the turns and the reactions that still run, then releases what the container built", async () => {
    const log: string[] = [];
    const clock = testClock();
    const backend = createBackend(boxed(withTimers([RememberTickController, RememberStartController], EndlessRememberHandler), log), {
      schedule: clock.schedule,
      reportError: error => { log.push(`reported: ${(error as Error).message}`); }
    });
    backend.get(Box);
    backend.start();
    await flushPromises();
    const reacting = new Promise<void>(resolve => { received = resolve; });
    await backend.send(new Greet("Ada"));
    await reacting;
    const grace = new AbortController();

    const stopping = backend.stop(Promise.resolve(), grace.signal);
    await flushPromises();
    expect(log).toEqual([]);
    grace.abort();
    await stopping;

    expect(log).toEqual(["reported: The backend stopped before these ended: the start of RememberStartController, a turn of RememberTickController, a reaction with Remember", "box released"]);
  });

  test("with a grace whose work ends, leaves no listener on its signal", async () => {
    const grace = new AbortController();

    await createBackend(modules()).stop(Promise.resolve(), grace.signal);

    expect(getEventListeners(grace.signal, "abort")).toEqual([]);
  });

  test("with a grace, fails with the error of the requests that the server serves, when they fail", async () => {
    await expect(createBackend(modules()).stop(Promise.reject(new Error("the server failed")), new AbortController().signal)).rejects.toThrow("the server failed");
  });

  test("with a grace, leaves no listener on its signal when it fails", async () => {
    const grace = new AbortController();

    await createBackend(modules()).stop(Promise.reject(new Error("the server failed")), grace.signal).catch(() => undefined);

    expect(getEventListeners(grace.signal, "abort")).toEqual([]);
  });

  test("once the grace ended, a request that still runs is the server's: the backend reports nothing, and releases", async () => {
    const log: string[] = [];
    const reported: unknown[] = [];
    const backend = createBackend(boxed(modules(), log), { reportError: error => { reported.push(error); } });
    backend.get(Box);

    await backend.stop(new Promise(() => {}), AbortSignal.abort());

    expect(log).toEqual(["box released"]);
    expect(reported).toEqual([]);
  });

  test("a resource that fails to release is reported, and the others are released", async () => {
    const log: string[] = [];
    const reported: unknown[] = [];
    const { definitions, contexts } = boxed(modules(), log);
    const stuck = (): Lamp => ({ [Symbol.dispose]: () => { throw new Error("stuck"); } });
    const backend = createBackend({ definitions: [...definitions, ["src/backend/lamp/di.ts", container => { container.setLazy(Lamp, stuck); }]], contexts }, { reportError: error => { reported.push(error); } });
    backend.get(Box);
    backend.get(Lamp);

    await backend.stop();

    expect(log).toEqual(["box released"]);
    expect(reported).toEqual([new AggregateError([new Error("stuck")], "1 instance failed to release")]);
  });
});
