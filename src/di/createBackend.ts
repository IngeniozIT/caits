import type { DomainEvent } from "../DomainEvent.js";
import { BackendEventBus, type Published } from "../messaging/BackendEventBus.js";
import { ContextMap, type Envelope, type Translation } from "../messaging/ContextMap.js";
import { giveAnswers } from "../messaging/ErrorResponses.js";
import { EventController } from "../messaging/EventController.js";
import { EventPublisher } from "../messaging/EventPublisher.js";
import { InProcessMessageBus, UnknownInputError } from "../messaging/InProcessMessageBus.js";
import { MessageBus } from "../messaging/MessageBus.js";
import { ReportError, reportToConsole } from "../messaging/ReportError.js";
import { Rooms } from "../messaging/Rooms.js";
import { StartController } from "../messaging/StartController.js";
import { TimerController } from "../messaging/TimerController.js";
import { Container, type Concrete, type Key } from "./Container.js";
import type { BackendModules, Class } from "./discover.js";

export type BackendOptions = {
  /** The variables of the environment, which the container reads: those of the process when not given. */
  variables?: Readonly<Record<string, string | undefined>>;
  reportError?: ReportError;
  nextEventId?: () => string;
  /** The clock of the timer controllers: setInterval when not given. */
  schedule?: Schedule;
};

/** Runs a turn every `every` milliseconds, until the function that it gives is called. */
export type Schedule = (every: number, turn: () => void) => () => void;

/** The longest delay of setInterval, about 24 days: Node runs a timer with a longer one every millisecond. */
const MAX_EVERY = 2 ** 31 - 1;

const untilEndOrAbort = async (work: Promise<unknown>, signal: AbortSignal) => {
  const { promise: aborted, resolve: abort } = Promise.withResolvers<void>();
  const onAbort = () => { abort(); };
  signal.addEventListener("abort", onAbort);
  if (signal.aborted) abort();
  try {
    await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
};

const everyInterval: Schedule = (every, turn) => {
  const timer = setInterval(turn, every);
  return () => { clearInterval(timer); };
};

const isTimer = (type: Class): type is Concrete<TimerController<object>> => type.prototype instanceof TimerController;
const isEventController = (type: Class): type is Concrete<EventController> => type.prototype instanceof EventController;
const isStart = (type: Class): type is Concrete<StartController<object>> => type.prototype instanceof StartController;

type Listener = (event: DomainEvent) => void;

/**
 * Builds the backend in one container, in the environment that the variable ENVIRONMENT names: the di.ts of each context defines its
 * entries there, that of shared first, after those of the kernel (ReportError, MessageBus, EventPublisher, Rooms). The container builds a
 * handler at its first input DTO, and a controller at its first use, then keeps them: nothing is built when the backend starts, and an
 * entry or a variable that is absent shows at the first use that needs it. The data of a request live in its DTO, never in the
 * container: one handler serves every request.
 *
 * One EventPublisher serves the backend, and the kernel routes an event by its class, with the lines of every context map: the events
 * of shared that the lines that share it give go on the shared bus, to the lines that hear them; an event that a line reacts to goes
 * on the bus of the contexts, to that line. Each line gives input DTOs of its own context. An event carries what ties it to its origin.
 *
 * Each controller answers an error with the error responses of its own context, never with those of another: the backend gives them
 * with the controller.
 */
export function createBackend(modules: BackendModules, options: BackendOptions = {}) {
  const reportError = options.reportError ?? reportToConsole;
  const variables = options.variables ?? process.env;
  if (!variables.ENVIRONMENT) throw new Error("The backend starts in an environment, but the variable ENVIRONMENT is not set: give the file of variables of the environment (--env .infra/prod.env), or the variable itself. The tests read .infra/test.env.");
  const container = new Container(variables);
  const messageBus = new InProcessMessageBus();
  const listeners = new Set<Listener>();
  const owners = new Map<unknown, string>();

  /** The inputs that a line of the map of a context gives: those of its own context, never those of another. */
  const ownInputs = (name: string, inputs: object[]): object[] => {
    const foreign = inputs.find(input => owners.get(input.constructor) !== name);
    if (foreign) {
      if (!owners.has(foreign.constructor)) throw new UnknownInputError(foreign.constructor.name);
      throw new Error(`the context map of ${name} gives ${foreign.constructor.name}, an input of another context: a context map gives the inputs of its own context`);
    }
    return inputs;
  };
  /** The lines of every context map, as one: a line that gives inputs gives those of its context. */
  const map = new ContextMap(Object.entries(modules.contexts).flatMap(([name, context]) => context.map.map((line): Translation => line.kind === "shares" ? line : {
    ...line,
    inputs: (event: DomainEvent, envelope: Envelope) => ownInputs(name, line.inputs(event, envelope))
  })));

  /** The reactions to the events that run, and the name of their input: the stop reports those that outlive it. */
  const reactions = new Map<Promise<unknown>, string>();
  /** Sends the input that an event gives. */
  const react = (input: object): Promise<unknown> => {
    const reaction = messageBus.send(input);
    reactions.set(reaction, input.constructor.name);
    const forget = () => { reactions.delete(reaction); };
    void reaction.then(forget, forget);
    return reaction;
  };
  const nextEventId = options.nextEventId ?? (() => crypto.randomUUID());
  const sharedBus = new BackendEventBus({ map, send: react, nextEventId, reportError });
  const contextBus = new BackendEventBus({ map: { inputsFor: (event, envelope) => map.reactionsFor(event, envelope) }, send: react, nextEventId, reportError });
  const buses = [sharedBus, contextBus];
  /** Waits until every event published so far, on every bus, and every event they led to, has been carried. */
  const settled = async () => {
    while (buses.some(bus => bus.carrying)) await Promise.all(buses.map(bus => bus.settled()));
  };

  /**
   * An event that a handler publishes: the kernel routes it by its class. A line that fails is reported: the handler never waits for
   * the reactions, nor fails for them.
   */
  const publish = (event: DomainEvent) => {
    for (const listener of [...listeners]) listener(event);
    if (map.reactsTo(event)) contextBus.publish(event);
    if (map.hears(event)) sharedBus.publish(event);
    let told: DomainEvent[];
    try {
      told = map.eventsFor(event);
    } catch (error) {
      reportError(error);
      return;
    }
    for (const sharedEvent of told) sharedBus.publish(sharedEvent);
  };

  container.setValue(ReportError, reportError);
  container.setValue(MessageBus, messageBus);
  container.setValue(EventPublisher, { publish });
  container.setValue(Rooms, new Rooms(reportError));
  for (const [file, define] of modules.definitions) container.load(file, define);

  for (const [name, { useCases }] of Object.entries(modules.contexts)) {
    for (const { input, handler } of useCases) {
      owners.set(input, name);
      messageBus.subscribe(input as never, received => container.get(handler as Concrete<{ execute(input: unknown): unknown }>).execute(received));
    }
  }
  const controllers = Object.values(modules.contexts).flatMap(context => context.controllers);
  /** The lines of the error responses of the context of each controller. */
  const answersOf = new Map(Object.values(modules.contexts).flatMap(({ controllers: types, answers }) => types.map(type => [type, answers] as const)));
  /** A controller, with the error responses of its context: built at its first use, then kept. */
  const controllerOf = <C extends object>(type: abstract new (...args: never[]) => C): C => {
    const controller = container.get(type);
    giveAnswers(controller, answersOf.get(type) ?? []);
    return controller;
  };

  const schedule = options.schedule ?? everyInterval;
  const cancels: (() => void)[] = [];
  let started = false;
  /** The starts and the turns that run, and what each one is: the start of a start controller, or a turn of a timer controller. */
  const ongoing = new Map<Promise<void>, string>();
  /** Keeps a start or a turn until it ends: the stop waits for it, and reports it if it outlives the grace. */
  const keep = (work: Promise<void>, what: string) => {
    const kept: Promise<void> = work.finally(() => { ongoing.delete(kept); });
    ongoing.set(kept, what);
  };

  /** A timer controller, and its rhythm in milliseconds: one that Node cannot keep is refused. */
  const timerOf = (type: Concrete<TimerController<object>>) => {
    const timer = container.get(type);
    if (!(timer.every > 0 && timer.every <= MAX_EVERY)) throw new Error(`${type.name} runs every ${timer.every} ms, but its every is a number of milliseconds above 0, up to ${MAX_EVERY} (24 days): Node runs a longer one every millisecond`);
    return { timer, name: type.name };
  };

  /**
   * Runs a timer controller: a first turn at once, then one every `every` milliseconds, and never two turns at once. A timer of a day
   * runs in an app that restarts each day.
   */
  const run = ({ timer, name }: { timer: TimerController<object>; name: string }) => {
    let running = false;
    const turnNow = () => {
      if (running) return;
      running = true;
      keep(timer.tick().finally(() => { running = false; }), `a turn of ${name}`);
    };
    cancels.push(schedule(timer.every, turnNow));
    turnNow();
  };

  return {
    /**
     * Starts what serves from the start of the backend: the server calls it when it boots the backend. It builds the event controllers,
     * which get each event that the handlers publish from now on, the start controllers, which each send their DTO once, then the timer
     * controllers, each with a first turn at once. An entry or a variable that they need and that is absent shows now. A second call
     * starts nothing more. Each rhythm is checked before any start or timer runs: a timer that is refused leaves none running.
     */
    start: () => {
      if (started) return;
      const eventControllers = controllers.filter(isEventController).map(type => controllerOf(type));
      const starts = controllers.filter(isStart).map(type => ({ start: container.get(type), name: type.name }));
      const timers = controllers.filter(isTimer).map(timerOf);
      started = true;
      for (const eventController of eventControllers) listeners.add(event => { eventController.hear(event); });
      for (const { start, name } of starts) keep(start.start(), `the start of ${name}`);
      for (const timer of timers) run(timer);
    },
    /**
     * Stops what start started, and releases what the container built: the server calls it when it stops. It ends the rooms first: a stream
     * may have no end, and would hold the requests that the server waits for. Then it cancels the timers. It waits for the starts and the
     * turns that run, for the requests that the server still serves (`requestsDone`), and for the reactions to the events, until the grace
     * ends (`graceOver`, no limit without it): the backend reports those that still run then. Last, it releases what the container built. A
     * failure to release is reported.
     */
    stop: async (requestsDone?: Promise<unknown>, graceOver?: AbortSignal) => {
      container.get(Rooms).end();
      for (const cancel of cancels.splice(0)) cancel();
      const done = (async () => {
        while (ongoing.size > 0) await Promise.all([...ongoing.keys()]);
        await requestsDone;
        await settled();
      })();
      if (graceOver === undefined) await done;
      else {
        await untilEndOrAbort(done, graceOver);
        const running = [...ongoing.values(), ...[...reactions.values()].map(name => `a reaction with ${name}`)];
        if (running.length > 0) reportError(new Error(`The backend stopped before these ended: ${running.join(", ")}`));
      }
      try {
        await container.dispose();
      } catch (error) {
        reportError(error);
      }
    },
    /** Sends an input DTO to its handler. */
    send: (input: object): Promise<unknown> => messageBus.send(input),
    /** A controller, with the error responses of its context: built at its first use, then kept. */
    controller: controllerOf,
    /** Publishes an event of shared on the shared bus. */
    publish: (event: DomainEvent) => { sharedBus.publish(event); },
    redeliver: (published: Published) => { sharedBus.redeliver(published.event, published.envelope); },
    /** Watches every event on the shared bus, in its envelope. */
    subscribe: (listener: (published: Published) => void) => sharedBus.subscribe(listener),
    /** Watches every event that the handlers publish, before a context map shares it. */
    subscribeToContexts: (listener: (event: DomainEvent) => void): (() => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    settled,
    /** For the tests: what a key stands for, built now if nothing needed it before. */
    get: <T>(key: Key<T>): T => container.get(key),
    /** For the tests: the dependency that the backend uses from now on, in place of the one that its entries give. */
    use: <T, Given extends T>(key: Key<T>, value: Given): Given => container.replace(key, value)
  };
}

export type Backend = ReturnType<typeof createBackend>;
