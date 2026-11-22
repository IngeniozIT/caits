import { EventPublisher } from "../messaging/EventPublisher.js";
import { eventsFor } from "../messaging/FrontendContextMap.js";
import { FrontendEventBus } from "../messaging/FrontendEventBus.js";
import { InProcessMessageBus } from "../messaging/InProcessMessageBus.js";
import { createStore, type Store } from "../state/createStore.js";
import { Container, type Concrete } from "./Container.js";
import type { FrontendModules } from "./discoverFrontends.js";
import { Fetcher } from "./Fetcher.js";
import { isPublic, PUBLIC_PREFIX } from "./variables.js";

/** What a view gets of a frontend context: the event bus of the page, and the store of the context (none, for a context without one). */
export type ContextFrontend = { events: FrontendEventBus<object>; store: Store<unknown> | undefined };

/** The container of a page: it reads only the variables that the page sends to the browser. */
class PageContainer extends Container {
  override optionalEnv(name: string): string | undefined {
    if (!isPublic(name)) {
      throw new Error(`The frontend reads only ENVIRONMENT and the variables whose name starts with ${PUBLIC_PREFIX}, which the page sends to every visitor: ${name} stays in the backend. Read it in a di.ts of the backend, or name it ${PUBLIC_PREFIX}${name} if every visitor may read it.`);
    }
    return super.optionalEnv(name);
  }
}

/**
 * Builds the frontend of a page, in the environment that the variable ENVIRONMENT names: one container, where the di.ts of each context
 * defines its entries, that of shared first, after those of the kernel (Fetcher, EventPublisher); one event bus, which the views, the
 * handlers and the stores of every context share; and a message bus, which gives each input DTO to its handler. The container builds a
 * handler at its first DTO, then keeps it for the page. Each store gets the events that its lines read, and the lines of every context
 * map turn an event of the bus into the events that they give, on the same bus.
 */
export function createFrontend(modules: FrontendModules, { fetch, variables }: { fetch: Fetcher; variables: Readonly<Record<string, string | undefined>> }) {
  if (!variables.ENVIRONMENT) throw new Error("The frontend starts in an environment, but the variable ENVIRONMENT is not set: the page gives it with the variables of the server, and the tests read .infra/test.env.");
  const container = new PageContainer(variables);
  const events = new FrontendEventBus<object>();
  const bus = new InProcessMessageBus();
  container.setValue(Fetcher, fetch);
  container.setValue(EventPublisher, events);
  for (const [file, define] of modules.definitions) container.load(file, define);

  const contexts = Object.entries(modules.contexts);
  for (const [, { useCases }] of contexts) {
    for (const { input, handler } of useCases) {
      bus.subscribe(input as never, received => container.get(handler as Concrete<{ execute(input: unknown): unknown }>).execute(received) as never);
    }
  }
  const stores = new Map(contexts.flatMap(([name, { store }]) => store ? [[name, createStore(store, { events, bus })] as const] : []));
  const map = contexts.flatMap(([, context]) => context.map);
  events.subscribe(event => {
    for (const told of eventsFor(map, event)) events.publish(told);
  });

  return {
    container,
    events,
    bus,
    /** What the views of a context get: the event bus of the page, and the store of the context. */
    frontendOf(name: string): ContextFrontend {
      if (!(name in modules.contexts)) throw new Error(`No frontend context is named ${name}`);
      return { events, store: stores.get(name) };
    }
  };
}

export type Page = ReturnType<typeof createFrontend>;
