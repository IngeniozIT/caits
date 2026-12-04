import { describe, expect, test } from "vitest";
import { defineStore, on, StoreDefinition } from "./defineStore.js";

class Added {
  constructor(readonly amount: number) {}
}
class Saved {}
class SaveTotal {
  constructor(readonly total: number) {}
}

describe("the lines of a store", () => {
  test("a store holds its state at the start and its lines", () => {
    const line = on(Added, { reduce: (state: number, event) => state + event.amount });

    const store = defineStore(0, [line]);

    expect(store).toBeInstanceOf(StoreDefinition);
    expect([store.initialState, store.lines]).toStrictEqual([0, [line]]);
  });

  test("a line gives the state after its event, and the DTO that send gives from the state before the event", () => {
    const line = on(Added, { reduce: (state: number, event) => state + event.amount, send: (state: number) => new SaveTotal(state) });

    expect(line.answer(2, new Added(3))).toStrictEqual({ state: 5, input: new SaveTotal(2) });
  });

  test("a line without reduce keeps the state", () => {
    expect(on(Saved, { send: (state: number) => new SaveTotal(state) }).answer(4, new Saved())).toStrictEqual({ state: 4, input: new SaveTotal(4) });
  });

  test("a line without send sends nothing", () => {
    expect(on(Added, { reduce: (state: number, event) => state + event.amount }).answer(4, new Added(1))).toStrictEqual({ state: 5, input: undefined });
  });

  test("a line gives nothing for an event of another class", () => {
    const line = on(Added, { reduce: (state: number, event) => state + event.amount });

    expect(line.answer(1, new Saved())).toBeUndefined();
  });

  test("a line reads an event of a class that extends its own", () => {
    class AddedTwice extends Added {}
    const line = on(Added, { reduce: (state: number, event) => state + event.amount });

    expect(line.answer(1, new AddedTwice(2))).toStrictEqual({ state: 3, input: undefined });
  });
});
