import { describe, expect, test } from "vitest";
import { DomainEvent } from "../DomainEvent.js";
import { ContextMap, react, share, when } from "./ContextMap.js";

class Rang extends DomainEvent { constructor(readonly times: number) { super(); } }
class Asked extends DomainEvent {}
class Listen { constructor(readonly times: number, readonly eventId: string) {} }
class Count {}
class Heard extends DomainEvent { constructor(readonly times: number) { super(); } }
class Answered extends DomainEvent { constructor(readonly times: number) { super(); } }
class Store { constructor(readonly times: number, readonly eventId: string) {} }

const envelope = { eventId: "e1", correlationId: "c1" };

describe("a context map", () => {
  test("a line hears, shares or reacts, one only: the kernel reads the first on the shared bus, the others on the events of the context", () => {
    const map = new ContextMap([when(Rang, event => [new Count(), new Listen(event.times, "")]), share(Asked, () => [new Heard(1)]), react(Answered, () => [new Count()])]);
    expect(map.eventsFor(new Rang(1))).toEqual([]);
    expect(map.inputsFor(new Asked(), envelope)).toEqual([]);
    expect([map.inputsFor(new Answered(1), envelope), map.eventsFor(new Answered(1)), map.reactionsFor(new Rang(1), envelope), map.reactionsFor(new Asked(), envelope)]).toEqual([[], [], [], []]);
    expect(when(Rang, () => [])).toMatchObject({ kind: "hears", event: Rang });
    expect(share(Asked, () => [])).toMatchObject({ kind: "shares", event: Asked });
    expect(react(Answered, () => [])).toMatchObject({ kind: "reacts", event: Answered });
  });

  test("an event of the context that lines react to gives the input DTOs of each, in their order, with what the envelope says", () => {
    const map = new ContextMap([react(Answered, ({ times }, { eventId }) => [new Store(times, eventId)]), react(Asked, () => [new Count()]), react(Answered, () => [new Count()])]);
    expect(map.reactionsFor(new Answered(2), envelope)).toStrictEqual([new Store(2, "e1"), new Count()]);
    expect([map.reactsTo(new Answered(2)), map.reactsTo(new Asked()), map.reactsTo(new Rang(1))]).toEqual([true, true, false]);
  });

  test("a line that hears or shares is no reaction: the kernel carries to the context only the events that a line reacts to", () => {
    expect(new ContextMap([when(Rang, () => [new Count()]), share(Rang, () => [new Heard(1)])]).reactsTo(new Rang(1))).toBe(false);
  });
});
