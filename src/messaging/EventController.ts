import type { DomainEvent } from "../DomainEvent.js";
import { reportToConsole, type ReportError } from "./ReportError.js";
import type { Rooms } from "./Rooms.js";

type EventClass<E> = abstract new (...args: never[]) => E;

/** One line of an event controller: what the controller does with an event that it listens to. */
export type Listening = (event: DomainEvent) => void;

/** A line of an event controller: when a handler publishes this event, the controller writes its message to a room. */
export function on<E extends DomainEvent>(event: EventClass<E>, tell: (event: E) => void): Listening {
  return heard => { if (heard instanceof event) tell(heard); };
}

/**
 * Turns the events that the handlers publish into messages of the rooms: the other way of a controller, which turns what comes in
 * into an input DTO. `listens` holds its lines, `on(Event, event => this.rooms.to(room).emit(name, data))`: the controller names the
 * room and the message, and the kernel gives the message to the connections of the room. `end(name, data)` writes the last message of
 * the room, as the end of an answer: a stream that follows no other room then ends. The kernel builds it when the backend starts,
 * and gives it each event that a handler publishes. A line that fails is reported: the other lines run.
 */
export abstract class EventController {
  constructor(protected readonly rooms: Rooms, private readonly reportError: ReportError = reportToConsole) {}

  protected abstract readonly listens: readonly Listening[];

  /** Gives an event to each line that listens to it. */
  hear(event: DomainEvent): void {
    for (const tell of this.listens) {
      try {
        tell(event);
      } catch (error) {
        this.reportError(error);
      }
    }
  }
}
