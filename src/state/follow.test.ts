import { describe, expect, test } from "vitest";
import { FrontendEventBus } from "../messaging/FrontendEventBus.js";
import { InProcessMessageBus } from "../messaging/InProcessMessageBus.js";
import { createStore } from "./createStore.js";
import { defineStore, on } from "./defineStore.js";
import { follow } from "./follow.js";

class ValueSet {
  constructor(readonly value: number) {}
}

const setup = () => {
  const events = new FrontendEventBus<object>();
  const store = createStore(defineStore(1, [on(ValueSet, { reduce: (_state, event) => event.value })]), { events, bus: new InProcessMessageBus() });
  const shown: string[] = [];
  return { events, store, shown, show: (view: string) => { shown.push(view); } };
};
const present = (state: number) => `value ${state}`;

describe("follow", () => {
  test("shows what the current state presents at once", () => {
    const { events, store, shown, show } = setup();
    events.publish(new ValueSet(4));

    follow(store, present, show);

    expect(shown).toEqual(["value 4"]);
  });

  test("shows what each new state presents", () => {
    const { events, store, shown, show } = setup();
    follow(store, present, show);

    events.publish(new ValueSet(2));
    events.publish(new ValueSet(3));

    expect(shown).toEqual(["value 1", "value 2", "value 3"]);
  });

  test("shows nothing more once stopped", () => {
    const { events, store, shown, show } = setup();
    const stop = follow(store, present, show);

    stop();
    events.publish(new ValueSet(2));

    expect(shown).toEqual(["value 1"]);
  });

  test("no longer listens to the store once stopped", () => {
    const { store, show } = setup();
    const baseline = store.subscriberCount();
    const stop = follow(store, present, show);

    stop();

    expect(store.subscriberCount()).toBe(baseline);
  });
});
