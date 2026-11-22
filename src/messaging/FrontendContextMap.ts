type EventClass<E> = abstract new (...args: never[]) => E;

/**
 * One line of the context map of a frontend context: an event of the context shared that it hears, which becomes events of the context,
 * or an event of the context that it shares, which becomes events of the context shared.
 */
export type Line = { readonly shares: boolean; readonly event: EventClass<object>; readonly events: (event: unknown) => object[] };

/**
 * A line that hears the context shared, in the context map of a frontend context (its context-map.ts): when this event of shared comes
 * on the event bus of the page, the kernel publishes these events of the context there, and the store of the context reads them. A
 * context map names only its own context and the context shared: two contexts never name each other.
 */
export function when<E extends object>(event: EventClass<E>, events: (event: E) => object[]): Line {
  // The line reads only its event: another event gives none.
  return { shares: false, event, events: (heard: unknown) => heard instanceof event ? events(heard) : [] };
}

/**
 * A line that tells the other contexts: when a view, a component or a handler of the context publishes this event of its own on the
 * event bus of the page, the kernel publishes these events of shared there, and the context map of each context that hears them turns
 * them into events of its own. The event of the context holds what the events of shared need.
 */
export function share<E extends object>(event: EventClass<E>, events: (event: E) => object[]): Line {
  return { shares: true, event, events: (told: unknown) => told instanceof event ? events(told) : [] };
}

/**
 * The events that a map gives for an event, line by line, none when no line reads it: for an event of shared that it hears, events of
 * the context; for an event of the context that it shares, events of shared.
 */
export function eventsFor(map: readonly Line[], event: unknown): object[] {
  return map.flatMap(line => line.events(event));
}
