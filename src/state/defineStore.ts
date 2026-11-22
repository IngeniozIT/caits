type EventClass<E> = abstract new (...args: never[]) => E;

/** What a line of a store gives for an event that it reads: the state after the event, and the input DTO to send, if any. */
type Answer<S> = { readonly state: S; readonly input: object | undefined };

/** A line of a store. A method, so a store of any state is a store of the frontend. */
export interface StoreLine<S> {
  /** What the line gives for an event, or undefined for an event that it does not read. */
  answer(state: S, event: object): Answer<S> | undefined;
}

/** The store of a frontend context: its state at the start, and its lines, one per event that it reads. */
export class StoreDefinition<S> {
  constructor(readonly initialState: S, readonly lines: readonly StoreLine<S>[]) {}
}

/**
 * The store of a frontend context, in its file of presentation/store/: `export default defineStore<State>(initialState, [on(Event, { … })])`.
 * The store gets only the events that its lines read, and each line runs on its event, in the order of the lines.
 */
export function defineStore<S>(initialState: S, lines: readonly StoreLine<S>[]): StoreDefinition<S> {
  return new StoreDefinition(initialState, lines);
}

/**
 * A line of a store, for one class of event: `reduce(state, event)` gives the state after the event, and `send(state, event)` the
 * input DTO to send to the message bus, or undefined. `send` reads the state before the event. A line without `reduce` keeps the state,
 * and a line without `send` sends nothing.
 */
export function on<S, E extends object>(
  event: EventClass<E>,
  { reduce, send }: { readonly reduce?: (state: S, event: E) => NoInfer<S>; readonly send?: (state: S, event: E) => object | undefined }
): StoreLine<S> {
  return { answer: (state, heard) => heard instanceof event ? { input: send?.(state, heard), state: reduce ? reduce(state, heard) : state } : undefined };
}
