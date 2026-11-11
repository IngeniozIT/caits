import { getEventListeners } from "node:events";
import { afterEach, describe, expect, test, vi } from "vitest";
import { DomainEvent } from "../DomainEvent.js";
import { Controller } from "../messaging/Controller.js";
import type { EventPublisher } from "../messaging/EventPublisher.js";
import { react, share, when } from "../messaging/ContextMap.js";
import { MessageBus } from "../messaging/MessageBus.js";
import { ContextEvents } from "../messaging/ContextEvents.js";
import { RequestEvents } from "../messaging/RequestEvents.js";
import { TimerController } from "../messaging/TimerController.js";
import { Token } from "../Token.js";
import { bind } from "./Container.js";
import { createBackend, type Schedule } from "./createBackend.js";
import { DataDirectory } from "./DataDirectory.js";
import type { BackendModules } from "./discover.js";
import type { RequestContext } from "./RequestContext.js";
import type { Request } from "../messaging/Request.js";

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
type Box = object;
const Box = new Token<Box>();
type Lamp = object;
const Lamp = new Token<Lamp>();

class GreetHandler {
  constructor(private greeting: Greeting, private events: EventPublisher<Greeted>) {}
  execute(input: Greet): string {
    this.events.publish(new Greeted(input.name));
    return `${this.greeting} ${input.name}`;
  }
}
class RememberHandler {
  constructor(private memory: Memory, private requestContext: RequestContext) {}
  execute(input: Remember): string {
    this.memory.push(`${input.name}@${this.requestContext.correlationId}`);
    return `remembered ${input.name}`;
  }
}
class GreetController extends Controller<Greet, string> {
  protected toDto(request: Request): Greet { return new Greet(new URL(request.url).searchParams.get("name") ?? ""); }
  protected toResponse(output: string): Response { return new Response(output); }
}
class AnnounceHandler {
  constructor(private events: EventPublisher<Arrived>) {}
  execute(input: Announce): string {
    this.events.publish(new Arrived(input.name));
    return `announced ${input.name}`;
  }
}
/** A memory that publishes: built once for its context, it cannot use the publisher of a request. */
class NoisyMemory extends Array<string> {
  constructor(readonly events: EventPublisher<Greeted>) { super(); }
}

// Greeted is an event of the greeter, which its context map shares as Arrived, an event of the context shared, that the memory hears.
const modules = (): BackendModules => ({
  shared: [bind(Greeting).toValue("Hello")],
  contexts: {
    greeter: { bindings: [], useCases: [{ input: Greet, handler: GreetHandler }], controllers: [GreetController], map: [share(Greeted, event => [new Arrived(event.name)])] },
    memory: { bindings: [bind(Memory).toFactory(() => [])], useCases: [{ input: Remember, handler: RememberHandler }], controllers: [], map: [when(Arrived, event => [new Remember(event.name)])] }
  }
});
const withMaps = (maps: { greeter?: BackendModules["contexts"][string]["map"]; memory?: BackendModules["contexts"][string]["map"] }): BackendModules => {
  const { contexts, ...rest } = modules();
  return { ...rest, contexts: { greeter: { ...contexts.greeter, map: maps.greeter ?? contexts.greeter.map }, memory: { ...contexts.memory, map: maps.memory ?? contexts.memory.map } } };
};

// The greeter notes each greeting in a use case of its own, as a line of its map reacts to Greeted: the note publishes Noted, its own
// event too, which the map may share.
class Noted extends DomainEvent { constructor(readonly name: string) { super(); } }
class Note { constructor(readonly name: string, readonly eventId: string) {} }
type Notes = string[];
const Notes = new Token<Notes>();
class NoteHandler {
  constructor(private notes: Notes, private requestContext: RequestContext, private events: EventPublisher<Noted>) {}
  execute(input: Note): string {
    this.notes.push(`${input.name}#${input.eventId}@${this.requestContext.correlationId}`);
    this.events.publish(new Noted(input.name));
    return "noted";
  }
}
const noting = (map: BackendModules["contexts"][string]["map"]): BackendModules => {
  const { contexts, ...rest } = modules();
  const greeter = { ...contexts.greeter, bindings: [bind(Notes).toFactory(() => [])], useCases: [...contexts.greeter.useCases, { input: Note, handler: NoteHandler }], map };
  return { ...rest, contexts: { ...contexts, greeter } };
};
const notes = (event: Greeted, { eventId }: { readonly eventId: string }) => [new Note(event.name, eventId)];

/**
 * A controller that holds the message bus of its request, and its RequestContext, as a socket controller does, which sends a DTO for
 * each message.
 */
class BusController {
  constructor(readonly bus: MessageBus, readonly request: RequestContext) {}
}

// A context whose handler keeps the signal of each DTO that it serves, and listens to it without removing its listener, as a handler that
// marks its work abandoned when its client leaves. A probe that waits runs until its client leaves.
class Probe { constructor(readonly waits = false) {} }
type Signals = AbortSignal[];
const Signals = new Token<Signals>();
class ProbeHandler {
  constructor(private signals: Signals, private requestContext: RequestContext) {}
  async execute(input: Probe): Promise<string> {
    const { signal } = this.requestContext;
    this.signals.push(signal);
    const left = new Promise(resolve => { signal.addEventListener("abort", resolve); });
    if (input.waits) await left;
    return "probed";
  }
}
class ProbeController extends Controller<Probe, string> {
  protected toDto(): Probe { return new Probe(true); }
  protected toResponse(output: string): Response { return new Response(output); }
}
const probing = (): BackendModules => ({
  shared: [],
  contexts: { probe: { bindings: [bind(Signals).toFactory(() => [])], useCases: [{ input: Probe, handler: ProbeHandler }], controllers: [ProbeController, BusController], map: [] } }
});

afterEach(() => { vi.restoreAllMocks(); });

/** A controller that listens: to the events of its request, and to those of its context. */
class ListeningController {
  constructor(readonly bus: MessageBus, readonly request: RequestEvents, readonly context: ContextEvents) {}
}
const withListener = (replace: Parameters<typeof createBackend>[1] = {}) => {
  const { contexts, ...rest } = modules();
  return createBackend({ ...rest, contexts: { ...contexts, greeter: { ...contexts.greeter, controllers: [GreetController, ListeningController] } } }, replace);
};

// A timer of the memory: at each turn, it remembers "tick", in a request of its own.
class RememberTickController extends TimerController<Remember> {
  readonly every: number = 1000;
  protected toDto(): Remember { return new Remember("tick"); }
}
class BrokenTimerController extends TimerController<Remember> {
  readonly every = Number.NaN;
  protected toDto(): Remember { return new Remember("never"); }
}
/** Built at each turn of its timer, in the request of the turn, as it needs the RequestContext: it fails from its second build on. */
class Flaky {
  static builds = 0;
  constructor(readonly requestContext: RequestContext) {
    Flaky.builds++;
    if (Flaky.builds > 1) throw new Error("flaky");
  }
}
class FlakyTimerController extends TimerController<Remember> {
  readonly every: number = 1000;
  constructor(bus: MessageBus, readonly flaky: Flaky) { super(bus); }
  protected toDto(): Remember { return new Remember("flaky"); }
}
/** A handler that the test lets finish: its turn runs until then. */
let finishTurn: () => void = () => {};
class SlowRememberHandler {
  constructor(private memory: Memory) {}
  async execute(input: Remember): Promise<string> {
    this.memory.push(`${input.name} started`);
    await new Promise<void>(resolve => { finishTurn = resolve; });
    this.memory.push(`${input.name} done`);
    return "remembered";
  }
}
/** A handler that runs until the signal of its request aborts, then remembers it: one whose name starts with "deaf" never hears it. */
class WatchfulRememberHandler {
  constructor(private memory: Memory, private requestContext: RequestContext) {}
  async execute(input: Remember): Promise<string> {
    this.memory.push(`${input.name} started`);
    if (input.name.startsWith("deaf")) await new Promise(() => {});
    await new Promise(resolve => { this.requestContext.signal.addEventListener("abort", resolve); });
    this.memory.push(`${input.name} stopped`);
    return "remembered";
  }
}
class DeafTickController extends TimerController<Remember> {
  readonly every: number = 1000;
  protected toDto(): Remember { return new Remember("deaf tick"); }
}
const withTimers = (controllers: BackendModules["contexts"][string]["controllers"], handler: BackendModules["contexts"][string]["useCases"][number]["handler"] = RememberHandler): BackendModules => {
  const { contexts, ...rest } = modules();
  return { ...rest, contexts: { ...contexts, memory: { ...contexts.memory, useCases: [{ input: Remember, handler }], controllers } } };
};
/** A clock that the test turns: each timer, with its rhythm, and whether it was cancelled. */
function testClock() {
  const timers: { every: number; turn: () => void; cancelled: boolean }[] = [];
  const schedule: Schedule = (every, turn) => {
    const timer = { every, turn, cancelled: false };
    timers.push(timer);
    return () => { timer.cancelled = true; };
  };
  return { timers, schedule };
}
const released: string[] = [];
const resource = (name: string) => ({ [Symbol.asyncDispose]: async () => { released.push(name); } });

// A context whose classes nobody binds: a cache, which its adapter and its handler share, and the work of a request, which needs the
// RequestContext. Both release what they hold.
class Fetch { constructor(readonly key: string) {} }
type Store = { readonly cache: Cache };
const Store = new Token<Store>();
class Cache { readonly entries: string[] = []; }
class CachedStore implements Store { constructor(readonly cache: Cache) {} }
class Work implements Disposable {
  constructor(readonly requestContext: RequestContext) {}
  [Symbol.dispose](): void { released.push(`work of ${this.requestContext.correlationId}`); }
}
/** What the DTOs of a request share: it needs the publisher of the request, but not the RequestContext of its DTO. */
class Outbox implements Disposable {
  constructor(readonly publisher: EventPublisher<DomainEvent>) {}
  [Symbol.dispose](): void { released.push("outbox"); }
}
/** What each DTO saw: its cache, the cache of the store, its work, and its outbox. */
const seen: { cache: Cache; storeCache: Cache; work: Work; outbox: Outbox }[] = [];
/** Ends the fetch of a key that starts with "slow": the test lets it end. */
let finishFetch: () => void = () => {};
class FetchHandler implements AsyncDisposable {
  constructor(private cache: Cache, private store: Store, private work: Work, private outbox: Outbox) {}
  async execute(input: Fetch): Promise<string> {
    seen.push({ cache: this.cache, storeCache: this.store.cache, work: this.work, outbox: this.outbox });
    if (input.key.startsWith("slow")) await new Promise<void>(resolve => { finishFetch = resolve; });
    return `fetched ${input.key}`;
  }
  async [Symbol.asyncDispose](): Promise<void> { released.push("handler"); }
}
class FetchController extends Controller<Fetch, string> {
  protected toDto(request: Request): Fetch { return new Fetch(new URL(request.url).pathname.slice(1)); }
  protected toResponse(output: string): Response { return new Response(output); }
}
// Two contexts that keep files: one binds its own folder, the other reads the folder that shared binds.
class Where {}
class Elsewhere {}
class WhereHandler {
  constructor(private directory: DataDirectory) {}
  execute(_input: Where): string { return this.directory; }
}
class ElsewhereHandler {
  constructor(private directory: DataDirectory) {}
  execute(_input: Elsewhere): string { return this.directory; }
}
const keepingFiles = (): BackendModules => ({
  shared: [bind(DataDirectory).toValue("shared-folder")],
  contexts: {
    notes: { bindings: [bind(DataDirectory).toValue("notes-folder")], useCases: [{ input: Where, handler: WhereHandler }], controllers: [], map: [] },
    files: { bindings: [], useCases: [{ input: Elsewhere, handler: ElsewhereHandler }], controllers: [], map: [] }
  }
});

const fetching = (handler: BackendModules["contexts"][string]["useCases"][number]["handler"] = FetchHandler): BackendModules => ({
  shared: [],
  contexts: { fetcher: { bindings: [bind(Store).to(CachedStore)], useCases: [{ input: Fetch, handler }], controllers: [FetchController, BusController], map: [] } }
});

describe("a backend built from the bindings of its contexts", () => {
  test("sends an input to the context that handles it, whose events reach the other contexts without making it wait", async () => {
    const backend = createBackend(modules(), { nextEventId: () => "e1" });
    expect(await backend.send(new Greet("Ada"))).toBe("Hello Ada");
    expect(backend.get(Memory)).toEqual([]);
    await backend.settled();
    expect(backend.get(Memory)).toEqual(["Ada@system"]);
  });

  test("each request carries its correlation id to the reactions of the other contexts", async () => {
    const backend = createBackend(modules());
    await backend.send(new Greet("Ada"), { correlationId: "req-1" });
    await backend.settled();
    expect(backend.get(Memory)).toEqual(["Ada@req-1"]);
  });

  test("a handler reads in its RequestContext the signal that went with its DTO: it aborts when the client leaves while the handler runs, or came aborted", async () => {
    const backend = createBackend(probing());
    const client = new AbortController();
    const gone = new AbortController();
    gone.abort();
    const waiting = backend.send(new Probe(true), { signal: client.signal });
    await backend.send(new Probe(), { correlationId: "req-1", signal: gone.signal });
    const [staying, left] = backend.get(Signals);
    expect([staying.aborted, left.aborted]).toEqual([false, true]);
    client.abort("gone");
    expect(await waiting).toBe("probed");
    expect([staying.aborted, staying.reason]).toEqual([true, "gone"]);
  });

  test("a controller gives its handler the signal of its request: the handler sees its client leave", async () => {
    const backend = createBackend(probing());
    const client = new AbortController();
    const responding = backend.controller(ProbeController, { correlationId: "req-2" }).handle(new globalThis.Request("http://localhost/", { signal: client.signal }));
    await vi.waitFor(() => { expect(backend.get(Signals)).toHaveLength(1); });
    const [signal] = backend.get(Signals);
    expect(signal.aborted).toBe(false);
    client.abort();
    expect(await (await responding).text()).toBe("probed");
    expect(signal.aborted).toBe(true);
  });

  test("a DTO that the backend sends without a signal, as a test does, gets a signal that does not abort", async () => {
    const backend = createBackend(probing());
    await backend.send(new Probe());
    const [signal] = backend.get(Signals);
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
  });

  test("builds a controller for a request", async () => {
    const backend = createBackend(modules());
    const response = await backend.controller(GreetController, { correlationId: "req-2" }).handle(new globalThis.Request("http://localhost/?name=Bob"));
    expect(await response.text()).toBe("Hello Bob");
    expect(backend.controller(GreetController)).not.toBe(backend.controller(GreetController));
  });

  test("a MessageBus bound in shared takes the place of the message bus of the requests: a test reads the DTOs that the controllers send", async () => {
    const sent: unknown[] = [];
    const bus: MessageBus = { send: dto => { sent.push(dto); return Promise.resolve("recorded" as never); } };
    const backend = createBackend(modules(), { replace: { shared: [bind(MessageBus).toValue(bus)] } });
    const response = await backend.controller(GreetController).handle(new globalThis.Request("http://localhost/?name=Bob"));
    expect(await response.text()).toBe("recorded");
    expect(sent).toEqual([new Greet("Bob")]);
  });

  test("a class that nobody binds is one instance for its context, which its adapters and its handlers share in every request; one that needs the RequestContext is built for each DTO", async () => {
    seen.length = 0;
    const backend = createBackend(fetching());
    await backend.send(new Fetch("a"), { correlationId: "first" });
    await backend.controller(FetchController, { correlationId: "second" }).handle(new globalThis.Request("http://localhost/b"));

    expect(seen[0].cache).toBe(seen[0].storeCache);
    expect(seen[1].cache).toBe(seen[0].cache);
    expect([seen[0].work.requestContext.correlationId, seen[1].work.requestContext.correlationId]).toEqual(["first", "second"]);
  });

  test("a DTO releases what it built and created for itself when it ends: its work, its handler; its request releases what its DTOs share once none of them runs: its outbox; but not what its context built", async () => {
    released.length = 0;
    seen.length = 0;
    const backend = createBackend(fetching());
    const { bus } = backend.controller(BusController, { correlationId: "socket" });
    const slow = bus.send(new Fetch("slow one"));
    expect(await bus.send(new Fetch("two"))).toBe("fetched two");
    expect(released).toEqual(["handler", "work of socket"]);
    expect(seen[1].outbox).toBe(seen[0].outbox);
    expect(seen[1].work).not.toBe(seen[0].work);
    finishFetch();
    expect(await slow).toBe("fetched slow one");
    expect(released).toEqual(["handler", "work of socket", "handler", "work of socket", "outbox"]);

    // A socket sends its next message in the same request: what it needs is built again, then released again.
    await bus.send(new Fetch("three"));
    expect(released).toEqual(["handler", "work of socket", "handler", "work of socket", "outbox", "handler", "work of socket", "outbox"]);
  });

  test("a release that fails is reported: the request gets its answer anyway", async () => {
    const reported: unknown[] = [];
    class BrokenHandler {
      execute(_input: Fetch): string { return "answered"; }
      [Symbol.dispose](): void { throw new Error("stuck"); }
    }
    const backend = createBackend(fetching(BrokenHandler), { reportError: error => { reported.push(error); } });
    expect(await backend.send(new Fetch("a"))).toBe("answered");
    expect(reported).toEqual([new AggregateError([new Error("stuck")], "1 instance failed to release")]);
  });

  test("a request follows the signal that goes with its DTOs once, and each DTO gets a signal of its own, which follows the request while the DTO runs: a socket sends each of its messages with the same signal, and what its handlers listen to leaves with each message", async () => {
    const backend = createBackend(probing());
    const client = new AbortController();
    const { bus, request } = backend.controller(BusController, { correlationId: "socket" });
    for (let message = 0; message < 5; message++) await bus.send(new Probe(), { signal: client.signal });
    const waiting = bus.send(new Probe(true), { signal: client.signal });

    expect(getEventListeners(client.signal, "abort")).toHaveLength(1);
    // The handlers of the five messages that ended listened to the signal of their DTO: only the message that runs follows the request.
    expect(getEventListeners(request.signal, "abort")).toHaveLength(1);
    client.abort("closed");
    expect(await waiting).toBe("probed");
    const signals = backend.get(Signals);
    expect(new Set(signals).size).toBe(6);
    expect(signals.map(({ aborted, reason }) => aborted ? String(reason) : "running")).toEqual(["running", "running", "running", "running", "running", "closed"]);
    expect(getEventListeners(request.signal, "abort")).toHaveLength(0);
  });

  test("refuses an input or a controller no context owns, and tells where to write it", async () => {
    const backend = createBackend(modules());
    await expect(backend.send(new Unknown())).rejects.toThrow(
      "No handler takes Unknown: write one next to its DTO, in <use-case>.handler.ts, with execute(input: Unknown)"
    );
    expect(() => backend.controller(class Stray {})).toThrow(
      "No context has the controller Stray: write it in the folder of its use case, as <use-case>.<name>.controller.ts"
    );
  });

  test("a dependency is built only when something needs it, and once", async () => {
    const memory = vi.fn(() => []);
    const backend = createBackend({ ...modules(), contexts: { ...modules().contexts, memory: { ...modules().contexts.memory, bindings: [bind(Memory).toFactory(memory)] } } });
    expect(memory).not.toHaveBeenCalled();
    await backend.send(new Remember("a"));
    await backend.send(new Remember("b"));
    expect(memory).toHaveBeenCalledTimes(1);
  });

  test("a dependency built once for its context cannot use what only a request gives: the backend refuses it when it starts", () => {
    expect(() => createBackend(modules(), { replace: { memory: [bind(Memory).to(NoisyMemory)] } })).toThrow("Nothing is bound to RememberHandler → Memory → EventPublisher");
  });

  test("the bindings given replace those of a context, or those of shared for every context", async () => {
    const backend = createBackend(modules(), { replace: { shared: [bind(Greeting).toValue("Hi")], memory: [bind(Memory).toFactory(() => ["kept"])] } });
    expect(await backend.send(new Greet("Ada"))).toBe("Hi Ada");
    await backend.settled();
    expect(backend.get(Memory)).toEqual(["kept", "Ada@system"]);
    expect(backend.get(Greeting)).toBe("Hi");
    const greeter = createBackend(modules(), { replace: { shared: [bind(Greeting).toValue("Hi")], greeter: [bind(Greeting).toValue("Hey")] } });
    expect(await greeter.send(new Greet("Ada"))).toBe("Hey Ada");
  });

  test("the data folder that the options give takes the place of the one that shared or a context binds, in every context", async () => {
    const own = createBackend(keepingFiles());
    expect([await own.send(new Where()), await own.send(new Elsewhere()), own.get(DataDirectory)]).toEqual(["notes-folder", "shared-folder", "shared-folder"]);
    const test = createBackend(keepingFiles(), { dataDirectory: "/tmp/the-test" });
    expect([await test.send(new Where()), await test.send(new Elsewhere()), test.get(DataDirectory)]).toEqual(["/tmp/the-test", "/tmp/the-test", "/tmp/the-test"]);
  });

  test("a shared dependency is built once, for every context", async () => {
    const box = vi.fn(() => ({}));
    const backend = createBackend({ ...modules(), shared: [...modules().shared, bind(Box).toFactory(box)] }, { replace: { greeter: [bind(Greeting).toValue("Hi")] } });
    expect(backend.get(Box)).toBe(backend.get(Box));
    expect(box).toHaveBeenCalledTimes(1);
    expect(await backend.send(new Greet("Ada"))).toBe("Hi Ada");
  });

  test("a test reads a dependency by its token, but not one that nothing binds, or that two contexts each bind", () => {
    const backend = createBackend(modules(), { replace: { greeter: [bind(Box).toValue({})], memory: [bind(Box).toValue({})] } });
    expect(backend.get(Memory)).toEqual([]);
    expect(backend.get(Greeting)).toBe("Hello");
    expect(() => backend.get(new Token("nothing"))).toThrow("No context binds nothing");
    expect(() => backend.get(Box)).toThrow("The contexts greeter, memory each bind Box");
  });

  test("a test gives the dependency that the contexts use from now on, even after they built their own", async () => {
    const backend = createBackend(modules());
    await backend.send(new Remember("Ada"));
    const kept: string[] = [];
    expect(backend.use(Memory, kept)).toBe(kept);
    backend.use(Greeting, "Hi");
    expect(await backend.send(new Greet("Bob"))).toBe("Hi Bob");
    await backend.settled();
    expect(kept).toEqual(["Bob@system"]);
    expect(() => backend.use(new Token("nothing"), 1)).toThrow("No context binds nothing");
  });

  test("publishes, delivers again, lets anyone watch, and settles", async () => {
    const backend = createBackend(modules(), { nextEventId: () => "e1" });
    const seen: unknown[] = [];
    backend.subscribe(published => seen.push(published));
    backend.publish(new Arrived("Ada"));
    backend.redeliver({ event: new Arrived("Ada"), envelope: { eventId: "e1", correlationId: "req-3" } });
    await backend.settled();
    expect(seen).toEqual([
      { event: new Arrived("Ada"), envelope: { eventId: "e1", correlationId: "system" } },
      { event: new Arrived("Ada"), envelope: { eventId: "e1", correlationId: "req-3" } }
    ]);
    expect(backend.get(Memory)).toEqual(["Ada@system", "Ada@req-3"]);
  });

  test("by default, gives each event a random id and writes the failures to the console", async () => {
    const console = vi.spyOn(globalThis.console, "error").mockImplementation(() => undefined);
    const backend = createBackend(modules(), { replace: { memory: [bind(Memory).toFactory(() => { throw new Error("memory lost"); })] } });
    const seen: string[] = [];
    backend.subscribe(({ envelope }) => seen.push(envelope.eventId));
    expect(await backend.send(new Greet("Ada"))).toBe("Hello Ada");
    await backend.settled();
    expect(seen).toEqual([expect.stringMatching(/^[0-9a-f-]{36}$/)]);
    expect(console).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("memory lost") as string }));
  });

  test("a context map gives only the inputs of its own context: one that gives the input of another context is reported, and sends nothing", async () => {
    const reported: unknown[] = [];
    const backend = createBackend(withMaps({ memory: [when(Arrived, event => [new Greet(event.name)])] }), { reportError: error => { reported.push(error); } });
    const greeted: string[] = [];
    backend.subscribe(({ event }) => greeted.push((event as Arrived).name));

    await backend.send(new Greet("Ada"));
    await backend.settled();

    expect(greeted).toEqual(["Ada"]);
    expect(reported).toEqual([new Error("the context map of memory gives Greet, an input of another context: a context map gives the inputs of its own context")]);
  });
});

describe("the context maps of the backend", () => {
  test("a handler publishes an event of its context: its context map shares it on the shared bus, in the request of the handler", async () => {
    const backend = createBackend(modules(), { nextEventId: () => "e1" });
    const told: unknown[] = [];
    const seen: unknown[] = [];
    backend.subscribeToContexts(event => told.push(event));
    backend.subscribe(published => seen.push(published));

    await backend.send(new Greet("Ada"), { correlationId: "req-1" });

    expect(told).toEqual([new Greeted("Ada")]);
    expect(seen).toEqual([{ event: new Arrived("Ada"), envelope: { eventId: "e1", correlationId: "req-1" } }]);
  });

  test("an event that the map of its context does not share stays in its context: no other context hears it", async () => {
    const backend = createBackend(withMaps({ greeter: [], memory: [when(Greeted, event => [new Remember(event.name)])] }));
    const seen: unknown[] = [];
    backend.subscribe(published => seen.push(published));

    await backend.send(new Greet("Ada"));
    await backend.settled();

    expect(seen).toEqual([]);
    expect(backend.get(Memory)).toEqual([]);
  });

  test("a context map shares only the events of its own context", async () => {
    const backend = createBackend(withMaps({ memory: [when(Arrived, event => [new Remember(event.name)]), share(Greeted, event => [new Arrived(`${event.name} again`)])] }));

    await backend.send(new Greet("Ada"));
    await backend.settled();

    expect(backend.get(Memory)).toEqual(["Ada@system"]);
  });

  test("a line that shares hears nothing on the shared bus", async () => {
    const reported: unknown[] = [];
    const backend = createBackend(withMaps({ memory: [share(Arrived, () => [new Greeted("nobody")])] }), { reportError: error => { reported.push(error); } });

    backend.publish(new Arrived("Ada"));
    await backend.settled();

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

  test("a test watches the events of the contexts until it stops", async () => {
    const backend = createBackend(modules());
    const told: unknown[] = [];
    const stop = backend.subscribeToContexts(event => told.push(event));

    await backend.send(new Greet("Ada"));
    stop();
    await backend.send(new Greet("Bob"));

    expect(told).toEqual([new Greeted("Ada")]);
  });

  test("a line that reacts to an event of its context sends its inputs to the same context, later, each in a request of its own with the correlation id of the handler, and the event never goes on the shared bus", async () => {
    const ids = ["e1", "e2"];
    const backend = createBackend(noting([react(Greeted, notes), share(Greeted, event => [new Arrived(event.name)])]), { nextEventId: () => ids.shift() ?? "none" });
    const seen: unknown[] = [];
    backend.subscribe(published => seen.push(published));
    const noted = backend.get(Notes);

    expect(await backend.send(new Greet("Ada"), { correlationId: "req-1" })).toBe("Hello Ada");
    expect(noted).toEqual([]);
    await backend.settled();

    expect(noted).toEqual(["Ada#e1@req-1"]);
    expect(seen).toEqual([{ event: new Arrived("Ada"), envelope: { eventId: "e2", correlationId: "req-1" } }]);
    expect(backend.get(Memory)).toEqual(["Ada@req-1"]);
  });

  test("an event that no line of its context reacts to stays off the bus of its context: it takes no id", async () => {
    const ids = ["e1", "e2"];
    const backend = createBackend(noting([react(Noted, () => [new Note("never", "")]), share(Greeted, event => [new Arrived(event.name)])]), { nextEventId: () => ids.shift() ?? "none" });
    const seen: string[] = [];
    backend.subscribe(({ envelope }) => seen.push(envelope.eventId));

    await backend.send(new Greet("Ada"));
    await backend.settled();

    expect(seen).toEqual(["e1"]);
    expect(backend.get(Notes)).toEqual([]);
  });

  test("a line that reacts gives only the inputs of its own context: one that gives the input of another context is reported, and sends nothing", async () => {
    const reported: unknown[] = [];
    const backend = createBackend(noting([react(Greeted, event => [new Remember(event.name)])]), { reportError: error => { reported.push(error); } });

    await backend.send(new Greet("Ada"));
    await backend.settled();

    expect(backend.get(Memory)).toEqual([]);
    expect(reported).toEqual([new Error("the context map of greeter gives Remember, an input of another context: a context map gives the inputs of its own context")]);
  });

  test("a line that reacts and fails is reported: the handler still answers, and the event is still shared", async () => {
    const reported: unknown[] = [];
    const backend = createBackend(noting([react(Greeted, () => { throw new Error("reaction down"); }), share(Greeted, event => [new Arrived(event.name)])]), { reportError: error => { reported.push(error); } });

    expect(await backend.send(new Greet("Ada"))).toBe("Hello Ada");
    await backend.settled();

    expect(reported).toEqual([new Error("reaction down")]);
    expect(backend.get(Memory)).toEqual(["Ada@system"]);
  });

  test("the backend settles, and stops, once the reactions of the contexts and every event that they led to, on every bus, are carried", async () => {
    const chain = () => noting([react(Greeted, notes), share(Noted, event => [new Arrived(`${event.name} noted`)])]);
    const settling = createBackend(chain(), { nextEventId: () => "e1" });
    await settling.send(new Greet("Ada"));
    await settling.settled();
    expect([settling.get(Notes), settling.get(Memory)]).toEqual([["Ada#e1@system"], ["Ada noted@system"]]);

    const stopping = createBackend(chain(), { nextEventId: () => "e1" });
    const [noted, remembered] = [stopping.get(Notes), stopping.get(Memory)];
    await stopping.send(new Greet("Bob"));
    await stopping.stop(Promise.resolve(), new AbortController().signal);
    expect([noted, remembered]).toEqual([["Bob#e1@system"], ["Bob noted@system"]]);
  });

  test("the handlers of the context shared publish its events on the shared bus: no context map shares them", async () => {
    const { contexts, ...rest } = modules();
    const announcer = { bindings: [], useCases: [{ input: Announce, handler: AnnounceHandler }], controllers: [], map: [] };
    const backend = createBackend({ ...rest, contexts: { ...contexts, shared: announcer } }, { nextEventId: () => "e1" });
    const seen: unknown[] = [];
    backend.subscribe(published => seen.push(published));

    expect(await backend.send(new Announce("Ada"), { correlationId: "req-1" })).toBe("announced Ada");
    await backend.settled();

    expect(seen).toEqual([{ event: new Arrived("Ada"), envelope: { eventId: "e1", correlationId: "req-1" } }]);
    expect(backend.get(Memory)).toEqual(["Ada@req-1"]);
  });
});

describe("a backend that runs while the server runs", () => {
  test("start runs a first turn of each timer controller of each context at once, then one at its rhythm, each turn in a request of its own", async () => {
    const clock = testClock();
    const backend = createBackend(withTimers([RememberTickController]), { schedule: clock.schedule });
    const memory = backend.get(Memory);
    backend.start();
    expect(clock.timers.map(({ every }) => every)).toEqual([1000]);
    await vi.waitFor(() => { expect(memory).toHaveLength(1); });

    clock.timers[0].turn();
    await vi.waitFor(() => { expect(memory).toHaveLength(2); });
    clock.timers[0].turn();
    await vi.waitFor(() => { expect(memory).toHaveLength(3); });
    await backend.stop();

    expect(memory.every(entry => /^tick@[0-9a-f-]{36}$/.test(entry))).toBe(true);
    expect(new Set(memory).size).toBe(3);
  });

  test("a turn waits for the last one to end: the timer skips it", async () => {
    const clock = testClock();
    const backend = createBackend(withTimers([RememberTickController], SlowRememberHandler), { schedule: clock.schedule });
    backend.start();

    clock.timers[0].turn();
    await vi.waitFor(() => { expect(backend.get(Memory)).toEqual(["tick started"]); });
    clock.timers[0].turn();
    finishTurn();
    await vi.waitFor(() => { expect(backend.get(Memory)).toEqual(["tick started", "tick done"]); });
    clock.timers[0].turn();
    await vi.waitFor(() => { expect(backend.get(Memory)).toEqual(["tick started", "tick done", "tick started"]); });
    finishTurn();
    await backend.stop();
  });

  test("a turn whose controller cannot be built is reported: the next turn comes anyway", async () => {
    Flaky.builds = 0;
    const reported: unknown[] = [];
    const clock = testClock();
    const backend = createBackend(withTimers([FlakyTimerController]), { schedule: clock.schedule, reportError: error => { reported.push(error); } });
    backend.start();
    clock.timers[0].turn();
    await vi.waitFor(() => { expect(reported).toEqual([new Error("flaky")]); });
    clock.timers[0].turn();
    await vi.waitFor(() => { expect(reported).toEqual([new Error("flaky"), new Error("flaky")]); });
    await backend.stop();
  });

  test("start twice starts each timer once", () => {
    const clock = testClock();
    const backend = createBackend(withTimers([RememberTickController]), { schedule: clock.schedule });
    backend.start();
    backend.start();
    expect(clock.timers).toHaveLength(1);
  });

  test("a timer whose rhythm is not a number of milliseconds above 0, up to 2^31 - 1, is refused at start: no timer runs, and the next start refuses it again", () => {
    const clock = testClock();
    const backend = createBackend(withTimers([RememberTickController, BrokenTimerController]), { schedule: clock.schedule });
    const refusal = "BrokenTimerController runs every NaN ms, but its every is a number of milliseconds above 0, up to 2147483647 (24 days): Node runs a longer one every millisecond";
    expect(() => { backend.start(); }).toThrow(refusal);
    expect(clock.timers).toEqual([]);
    expect(() => { backend.start(); }).toThrow(refusal);
    const startEvery = (every: number) => () => { createBackend(withTimers([class EveryTimerController extends RememberTickController { override readonly every = every; }]), { schedule: testClock().schedule }).start(); };
    expect(startEvery(0)).toThrow("EveryTimerController runs every 0 ms");
    expect(startEvery(2 ** 31)).toThrow("EveryTimerController runs every 2147483648 ms");
    expect(startEvery(2 ** 31 - 1)).not.toThrow();
  });

  test("stop cancels the timers, waits for the turns that run, then releases what the contexts built, and last what shared built", async () => {
    released.length = 0;
    const clock = testClock();
    const { contexts, shared } = withTimers([RememberTickController], SlowRememberHandler);
    const backend = createBackend({
      shared: [...shared, bind(Box).toFactory(() => resource("shared"))],
      contexts: { ...contexts, memory: { ...contexts.memory, bindings: [...contexts.memory.bindings, bind(Lamp).toFactory(() => resource("memory"))] } }
    }, { schedule: clock.schedule });
    backend.get(Box);
    backend.get(Lamp);
    backend.start();
    clock.timers[0].turn();
    await vi.waitFor(() => { expect(backend.get(Memory)).toEqual(["tick started"]); });

    let stopped = false;
    const stopping = backend.stop().then(() => { stopped = true; });
    await new Promise(resolve => { setTimeout(resolve, 20); });
    expect(clock.timers[0].cancelled).toBe(true);
    expect(stopped).toBe(false);
    expect(released).toEqual([]);
    finishTurn();
    await stopping;

    expect(backend.get(Memory)).toEqual([]);
    expect(released).toEqual(["memory", "shared"]);
  });

  test("the events of the contexts end as soon as the backend stops, before it waits for anything: their signal aborts", async () => {
    const backend = withListener();
    const { context } = backend.controller(ListeningController);
    let requestsEnd: () => void = () => {};
    expect(context.signal.aborted).toBe(false);

    const stopping = backend.stop(new Promise<void>(resolve => { requestsEnd = resolve; }));

    expect(context.signal.aborted).toBe(true);
    requestsEnd();
    await stopping;
  });

  test("a turn of a timer stops as soon as the backend stops: its signal aborts; a reaction keeps its signal until the grace ends", async () => {
    const clock = testClock();
    const backend = createBackend(withTimers([RememberTickController], WatchfulRememberHandler), { schedule: clock.schedule });
    const memory = backend.get(Memory);
    backend.start();
    clock.timers[0].turn();
    await backend.send(new Greet("Ada"));
    await vi.waitFor(() => { expect(memory.toSorted()).toEqual(["Ada started", "tick started"]); });
    const grace = new AbortController();

    const stopping = backend.stop(Promise.resolve(), grace.signal);

    await vi.waitFor(() => { expect(memory).toContain("tick stopped"); });
    await new Promise(resolve => { setTimeout(resolve, 10); });
    expect(memory).not.toContain("Ada stopped");
    const timers = () => process.getActiveResourcesInfo().filter(resource => resource === "Timeout").length;
    const before = timers();
    grace.abort();
    await stopping;
    expect(memory).toContain("Ada stopped");
    // The second that the reactions get once the grace ends leaves no timer behind.
    expect(timers()).toBe(before);
  });

  test("a backend whose turns, requests and reactions end before the grace stops then, without waiting for the end of the grace", async () => {
    released.length = 0;
    const { contexts, shared } = modules();
    const backend = createBackend({ shared: [...shared, bind(Box).toFactory(() => resource("shared"))], contexts });
    backend.get(Box);
    await backend.send(new Greet("Ada"));
    await backend.stop(Promise.resolve(), new AbortController().signal);
    expect(released).toEqual(["shared"]);
  });

  test("once the grace ends, the turns and the reactions get one more second: then the backend reports those that still run, and releases", async () => {
    released.length = 0;
    const reported: unknown[] = [];
    const clock = testClock();
    const { contexts, shared } = withTimers([DeafTickController], WatchfulRememberHandler);
    const backend = createBackend({ shared: [...shared, bind(Box).toFactory(() => resource("shared"))], contexts }, { schedule: clock.schedule, reportError: error => { reported.push(error); } });
    backend.get(Box);
    const memory = backend.get(Memory);
    backend.start();
    clock.timers[0].turn();
    await backend.send(new Greet("deaf Ada"));
    await backend.send(new Greet("Bob"));
    await vi.waitFor(() => { expect(memory).toHaveLength(3); });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const stopping = backend.stop(new Promise(() => {}), AbortSignal.abort());
      await vi.advanceTimersByTimeAsync(999);
      expect(released).toEqual([]);
      expect(memory).toContain("Bob stopped");
      await vi.advanceTimersByTimeAsync(1);
      await stopping;
    } finally {
      vi.useRealTimers();
    }
    expect(released).toEqual(["shared"]);
    expect(reported).toEqual([new Error("The backend stopped before these ended: a turn of DeafTickController, a reaction with Remember")]);
  });

  test("once the grace ends, a request that still runs is the server's: the backend releases one second later, and reports nothing", async () => {
    released.length = 0;
    const reported: unknown[] = [];
    const { contexts, shared } = modules();
    const backend = createBackend({ shared: [...shared, bind(Box).toFactory(() => resource("shared"))], contexts }, { reportError: error => { reported.push(error); } });
    backend.get(Box);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const stopping = backend.stop(new Promise(() => {}), AbortSignal.abort());
      await vi.advanceTimersByTimeAsync(1000);
      await stopping;
    } finally {
      vi.useRealTimers();
    }
    expect(released).toEqual(["shared"]);
    expect(reported).toEqual([]);
  });

  test("stop waits for the requests that the server still serves before it releases", async () => {
    released.length = 0;
    const { contexts, shared } = modules();
    const backend = createBackend({ shared: [...shared, bind(Box).toFactory(() => resource("shared"))], contexts });
    backend.get(Box);
    let requestsEnd: () => void = () => {};
    const stopping = backend.stop(new Promise<void>(resolve => { requestsEnd = resolve; }));
    await new Promise(resolve => { setTimeout(resolve, 10); });
    expect(released).toEqual([]);
    requestsEnd();
    await stopping;
    expect(released).toEqual(["shared"]);
  });

  test("a resource that fails to release is reported, and the others are released", async () => {
    released.length = 0;
    const reported: unknown[] = [];
    const { contexts, shared } = modules();
    const backend = createBackend({
      shared: [...shared, bind(Box).toFactory(() => resource("shared"))],
      contexts: { ...contexts, memory: { ...contexts.memory, bindings: [bind(Memory).toFactory(() => ({ [Symbol.asyncDispose]: () => Promise.reject(new Error("stuck")) }) as unknown as Memory)] } }
    }, { reportError: error => { reported.push(error); } });
    backend.get(Box);
    backend.get(Memory);
    await backend.stop();
    expect(released).toEqual(["shared"]);
    expect(reported).toEqual([new AggregateError([new Error("stuck")], "1 instance failed to release")]);
  });

  test("without a clock, the timers of Node run it", async () => {
    vi.useFakeTimers();
    try {
      const backend = createBackend(withTimers([RememberTickController]));
      const memory = backend.get(Memory);
      backend.start();
      await vi.advanceTimersByTimeAsync(2500);
      await backend.stop();
      await vi.advanceTimersByTimeAsync(5000);
      // The first turn at once, then one at 1 s and one at 2 s.
      expect(memory).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the events that a controller hears", () => {
  test("a request hears the events that its own handlers publish, until it stops listening: not those of another request", async () => {
    const backend = withListener();
    const first = backend.controller(ListeningController, { correlationId: "r1" });
    const heard: unknown[] = [];
    const stop = first.request.subscribe(event => heard.push(event));

    await first.bus.send(new Greet("Ada"));
    await backend.controller(ListeningController, { correlationId: "r2" }).bus.send(new Greet("Bob"));
    stop();
    await first.bus.send(new Greet("Cy"));

    expect(heard).toEqual([new Greeted("Ada")]);
  });

  test("a context hears the events of its handlers in every request, until it stops listening: not those of another context", async () => {
    const backend = withListener();
    const listening = backend.controller(ListeningController, { correlationId: "r1" });
    const heard: unknown[] = [];
    const stop = listening.context.subscribe(event => heard.push(event));

    await backend.send(new Greet("Ada"));
    await backend.controller(ListeningController, { correlationId: "r2" }).bus.send(new Greet("Bob"));
    await backend.send(new Remember("Cy"));
    stop();
    await backend.send(new Greet("Dan"));

    expect(heard).toEqual([new Greeted("Ada"), new Greeted("Bob")]);
  });

  test("a test gives its own: the controllers hear what the test publishes", () => {
    const request: RequestEvents = { subscribe: () => () => {} };
    const context: ContextEvents = { subscribe: () => () => {}, signal: new AbortController().signal };
    const listening = withListener({ replace: { shared: [bind(RequestEvents).toValue(request), bind(ContextEvents).toValue(context)] } })
      .controller(ListeningController);
    expect([listening.request, listening.context]).toEqual([request, context]);
    expect(listening.request).toBe(request);
    expect(listening.context).toBe(context);
  });
});
