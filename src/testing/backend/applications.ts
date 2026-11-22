import { createBackend } from "../../di/createBackend.js";
import { discovered } from "../../di/discovered.js";
import type { DomainEvent } from "../../DomainEvent.js";
import type { Published } from "../../messaging/BackendEventBus.js";

type EventType<E extends DomainEvent> = abstract new (...args: never[]) => E;

/** The whole backend, built from the di.ts of its contexts in the environment of the tests, with predictable ids. For the tests of the context maps. */
export function createTestBackendApplication() {
  const reportedErrors: unknown[] = [];
  const published: Published[] = [];
  let eventIds = 0;
  const backend = createBackend(discovered, {
    reportError: error => { reportedErrors.push(error); },
    nextEventId: () => `evt-${++eventIds}`
  });
  backend.subscribe(event => { published.push(event); });

  return {
    ...backend,
    reportedErrors,
    /** Every event of shared that the context maps shared, in its envelope, in the order they were published. */
    published,
    publishedNames: () => published.map(({ event }) => event.constructor.name),
    publishedOf: <E extends DomainEvent>(type: EventType<E>): E[] => published.flatMap(({ event }) => event instanceof type ? [event] : [])
  };
}

/**
 * Every context, built from its di.ts in the environment of the tests, but alone: no context map hears, shares or reacts to an event. A
 * test sends input DTOs and reads the events of their context that the handlers published. It starts no timer and no event controller.
 */
export function createTestApplication() {
  const published: DomainEvent[] = [];
  const reportedErrors: unknown[] = [];
  const alone = Object.fromEntries(Object.entries(discovered.contexts).map(([name, context]) => [name, { ...context, map: [] }]));
  const backend = createBackend({ ...discovered, contexts: alone }, { reportError: error => { reportedErrors.push(error); } });
  backend.subscribeToContexts(event => { published.push(event); });

  return {
    /** Sends an input DTO to its handler. */
    send: backend.send,
    /** What a key stands for, built now if no handler needed it before: the Fake that the di.ts gives in the environment of the tests. */
    get: backend.get,
    /**
     * Gives the dependency that the app uses in place of that of the di.ts: a test builds its own Fake, and keeps it to arrange and check
     * it. It comes at the start of the test: the container refuses to replace what the app used already.
     */
    use: backend.use,
    /** Every event the handlers published, in the order they published them. */
    published,
    publishedOf: <E extends DomainEvent>(type: EventType<E>): E[] => published.flatMap(event => event instanceof type ? [event] : []),
    /** The errors that the backend reported, as a handler reports one through ReportError, in their order. */
    reportedErrors
  };
}

export type TestBackendApplication = ReturnType<typeof createTestBackendApplication>;
export type TestApplication = ReturnType<typeof createTestApplication>;
