import { expect } from "vitest";
import { createBackend } from "../../di/createBackend.js";
import type { DomainEvent } from "../../DomainEvent.js";
import type { Translation } from "../../messaging/ContextMap.js";
import { EventPublisher } from "../../messaging/EventPublisher.js";

/**
 * A test of the lines `share` of a context map, written as a scenario: the event that a handler of the context publishes, then the events
 * of shared that the kernel puts on the shared bus. The backend of the scenario has one context, with these lines only.
 */
class ContextMapScenario {
  constructor(private readonly lines: Translation[], private readonly event: DomainEvent) {}

  /** The shared bus gets these events of shared, in this order, and no other, and the backend reports no error. */
  toBeConvertedTo(...events: DomainEvent[]): void {
    const reported: unknown[] = [];
    const backend = createBackend(
      { definitions: [], contexts: { context: { useCases: [], controllers: [], map: this.lines, answers: [] } } },
      { variables: { ENVIRONMENT: "test" }, reportError: error => { reported.push(error); } }
    );
    const shared: DomainEvent[] = [];
    backend.subscribe(({ event }) => { shared.push(event); });

    backend.get(EventPublisher).publish(this.event);

    expect(reported, "the errors that the backend reported").toStrictEqual([]);
    expect(shared, "the events of shared that the lines give").toStrictEqual(events);
  }
}

export const contextMapScenario = (lines: Translation[]) => ({
  expectTheEvent: (event: DomainEvent) => new ContextMapScenario(lines, event)
});
