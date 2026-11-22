import type { DomainEvent } from "../DomainEvent.js";

/** What a bus adds to an event it carries: an id of its own. A broker that delivers twice gives the same id twice. */
export type Envelope = { readonly eventId: string };

type EventClass<E> = abstract new (...args: never[]) => E;

/**
 * One line of the context map of a backend context (its context-map.ts): an event of the context shared that it hears, which becomes
 * input DTOs of the context; an event of the context that it shares, which becomes events of the context shared; or an event of the
 * context that it reacts to, which becomes input DTOs of the same context.
 */
export type Translation =
  | { readonly kind: "hears"; readonly event: EventClass<DomainEvent>; readonly inputs: (event: DomainEvent, envelope: Envelope) => object[] }
  | { readonly kind: "reacts"; readonly event: EventClass<DomainEvent>; readonly inputs: (event: DomainEvent, envelope: Envelope) => object[] }
  | { readonly kind: "shares"; readonly event: EventClass<DomainEvent>; readonly events: (event: DomainEvent) => DomainEvent[] };

/**
 * A line that hears the context shared: when this event of shared comes on the shared bus, the handlers of the context execute these
 * input DTOs. A context map names only its own context and the context shared: two contexts never name each other.
 */
export function when<E extends DomainEvent>(event: EventClass<E>, inputs: (event: E, envelope: Envelope) => object[]): Translation {
  // The line reads only its event: another event gives no input.
  return { kind: "hears", event, inputs: (heard, envelope) => heard instanceof event ? inputs(heard, envelope) : [] };
}

/**
 * A line that tells the other contexts: when a handler of the context publishes this event of its own, the context publishes these
 * events of shared on the shared bus, and the context map of each context that hears them turns them into inputs of its own. The event
 * of the context holds what the events of shared need.
 */
export function share<E extends DomainEvent>(event: EventClass<E>, events: (event: E) => DomainEvent[]): Translation {
  return { kind: "shares", event, events: (told: DomainEvent) => told instanceof event ? events(told) : [] };
}

/**
 * A line that reacts to the context itself: when a handler of the context publishes this event of its own, the handlers of the same
 * context execute these input DTOs, as for an event of shared: later, and the publisher never waits for them. The event never leaves
 * the context: a handler that a step must follow publishes its event, and the step lives in a use case of its own.
 */
export function react<E extends DomainEvent>(event: EventClass<E>, inputs: (event: E, envelope: Envelope) => object[]): Translation {
  return { kind: "reacts", event, inputs: (published, envelope) => published instanceof event ? inputs(published, envelope) : [] };
}

export class ContextMap {
  constructor(private readonly translations: Translation[]) {}

  /** The input DTOs that the lines that hear this event of shared give, none when no line hears it. */
  inputsFor(event: DomainEvent, envelope: Envelope): object[] {
    return this.translations.flatMap(translation => translation.kind === "hears" ? translation.inputs(event, envelope) : []);
  }

  /** The events of shared that the lines that share this event of the context give, none when no line shares it. */
  eventsFor(event: DomainEvent): DomainEvent[] {
    return this.translations.flatMap(translation => translation.kind === "shares" ? translation.events(event) : []);
  }

  /** The input DTOs that the lines that react to this event of the context give, none when no line reacts to it. */
  reactionsFor(event: DomainEvent, envelope: Envelope): object[] {
    return this.translations.flatMap(translation => translation.kind === "reacts" ? translation.inputs(event, envelope) : []);
  }

  /** Whether a line reacts to this event of the context: the kernel carries to the context only the events that it reacts to. */
  reactsTo(event: DomainEvent): boolean {
    return this.translations.some(translation => translation.kind === "reacts" && event instanceof translation.event);
  }

  /** Whether a line hears this event: it is an event of shared, which the kernel carries on the shared bus. */
  hears(event: DomainEvent): boolean {
    return this.translations.some(translation => translation.kind === "hears" && event instanceof translation.event);
  }
}
