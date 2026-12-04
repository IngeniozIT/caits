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

const envelope = { eventId: "e1" };

describe("a context map", () => {
  const lines = () => new ContextMap([when(Rang, event => [new Count(), new Listen(event.times, "")]), share(Asked, () => [new Heard(1)]), react(Answered, () => [new Count()])]);

  test("when makes a line that hears", () => {
    expect(when(Rang, () => [])).toMatchObject({ kind: "hears", event: Rang });
  });

  test("share makes a line that shares", () => {
    expect(share(Asked, () => [])).toMatchObject({ kind: "shares", event: Asked });
  });

  test("react makes a line that reacts", () => {
    expect(react(Answered, () => [])).toMatchObject({ kind: "reacts", event: Answered });
  });

  test("only the lines that hear give the inputs of an event of shared", () => {
    expect([lines().inputsFor(new Asked(), envelope), lines().inputsFor(new Answered(1), envelope)]).toEqual([[], []]);
  });

  test("only the lines that share give events of shared", () => {
    expect([lines().eventsFor(new Rang(1)), lines().eventsFor(new Answered(1))]).toEqual([[], []]);
  });

  test("only the lines that react give reactions", () => {
    expect([lines().reactionsFor(new Rang(1), envelope), lines().reactionsFor(new Asked(), envelope)]).toEqual([[], []]);
  });

  test("an event of the context that lines react to gives the input DTOs of each, in their order, with what the envelope says", () => {
    const map = new ContextMap([react(Answered, ({ times }, { eventId }) => [new Store(times, eventId)]), react(Asked, () => [new Count()]), react(Answered, () => [new Count()])]);
    expect(map.reactionsFor(new Answered(2), envelope)).toStrictEqual([new Store(2, "e1"), new Count()]);
  });

  test("a context map reacts to the events that one of its lines reacts to", () => {
    const map = new ContextMap([react(Answered, () => []), react(Asked, () => [])]);
    expect([map.reactsTo(new Answered(2)), map.reactsTo(new Asked()), map.reactsTo(new Rang(1))]).toEqual([true, true, false]);
  });

  test("a line that hears or shares is no reaction: the kernel carries to the context only the events that a line reacts to", () => {
    expect(new ContextMap([when(Rang, () => [new Count()]), share(Rang, () => [new Heard(1)])]).reactsTo(new Rang(1))).toBe(false);
  });

  test("an event of shared that lines hear gives the input DTOs of each, in their order, with what the envelope says", () => {
    const map = new ContextMap([when(Rang, ({ times }, { eventId }) => [new Listen(times, eventId)]), when(Asked, () => [new Count()]), when(Rang, () => [new Count()])]);
    expect(map.inputsFor(new Rang(2), envelope)).toStrictEqual([new Listen(2, "e1"), new Count()]);
  });

  test("a context map hears the events of shared that one of its lines hears", () => {
    const map = new ContextMap([when(Rang, () => []), when(Asked, () => [])]);
    expect([map.hears(new Rang(2)), map.hears(new Asked()), map.hears(new Answered(1))]).toEqual([true, true, false]);
  });

  test("a line that shares or reacts hears nothing: the kernel carries on the shared bus only the events that a line hears", () => {
    expect(new ContextMap([share(Rang, () => [new Heard(1)]), react(Rang, () => [new Count()])]).hears(new Rang(1))).toBe(false);
  });

  test("a line translates an event of a class that extends its own", () => {
    class RangLoud extends Rang {}
    const map = new ContextMap([when(Rang, ({ times }) => [new Listen(times, "")]), share(Rang, ({ times }) => [new Heard(times)]), react(Rang, ({ times }) => [new Store(times, "")])]);
    const loud = new RangLoud(3);
    expect([map.inputsFor(loud, envelope), map.eventsFor(loud), map.reactionsFor(loud, envelope)]).toStrictEqual([[new Listen(3, "")], [new Heard(3)], [new Store(3, "")]]);
  });

  test("a line hears, or reacts to, an event of a class that extends its own", () => {
    class RangLoud extends Rang {}
    const map = new ContextMap([when(Rang, () => []), react(Rang, () => [])]);
    expect([map.hears(new RangLoud(3)), map.reactsTo(new RangLoud(3))]).toEqual([true, true]);
  });
});
