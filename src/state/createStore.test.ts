import { afterEach, describe, expect, test, vi } from "vitest";
import { FrontendEventBus } from "../messaging/FrontendEventBus.js";
import { InProcessMessageBus } from "../messaging/InProcessMessageBus.js";
import { FakeMessageBus } from "../testing/shared/FakeMessageBus.js";
import { createStore } from "./createStore.js";
import { defineStore, on } from "./defineStore.js";

afterEach(() => { vi.restoreAllMocks(); });

class Added {
  constructor(readonly amount: number) {}
}
class Saved {}
class Ignored {}
class SaveTotal {
  constructor(readonly total: number) {}
}

const total = defineStore(0, [
  on(Added, { reduce: (state, event) => state + event.amount }),
  on(Saved, { send: state => new SaveTotal(state) })
]);

const setup = (reportError?: (error: unknown) => void) => {
  const events = new FrontendEventBus<object>();
  const bus = new FakeMessageBus();
  const store = createStore(total, { events, bus, ...(reportError ? { reportError } : {}) });
  return { events, bus, store };
};

describe("a store", () => {
  test("follows the events that its lines read and tells its subscribers, until they unsubscribe", () => {
    const { events, store } = setup();
    const seen: number[] = [];
    const stop = store.subscribe(state => seen.push(state));

    events.publish(new Added(2));
    events.publish(new Added(3));
    stop();
    events.publish(new Added(4));

    expect(seen).toEqual([2, 5]);
    expect(store.getState()).toBe(9);
    expect(store.subscriberCount()).toBe(0);
  });

  test("counts its subscribers", () => {
    const { store } = setup();
    store.subscribe(() => {});
    store.subscribe(() => {});
    expect(store.subscriberCount()).toBe(2);
  });

  test("an event that no line reads changes nothing and tells no subscriber", () => {
    const { events, store } = setup();
    const seen: number[] = [];
    store.subscribe(state => seen.push(state));

    events.publish(new Ignored());

    expect([seen, store.getState()]).toEqual([[], 0]);
  });

  test("tells its subscribers of an event that a line reads, even when the state stays the same", () => {
    const { events, store } = setup();
    const seen: number[] = [];
    store.subscribe(state => seen.push(state));

    events.publish(new Saved());

    expect(seen).toEqual([0]);
  });

  test("each line that reads an event runs, in the order of the lines: the next line reads the state that the line before gave", () => {
    const events = new FrontendEventBus<object>();
    const sent: unknown[] = [];
    const bus = new InProcessMessageBus();
    bus.subscribe(SaveTotal, input => { sent.push(input); });
    const store = createStore(defineStore(1, [
      on(Added, { reduce: (state, event) => state + event.amount, send: state => new SaveTotal(state) }),
      on(Added, { reduce: state => state * 10, send: state => new SaveTotal(state) })
    ]), { events, bus });

    events.publish(new Added(2));

    expect([store.getState(), sent]).toEqual([30, [new SaveTotal(1), new SaveTotal(3)]]);
  });

  test("a subscriber that unsubscribes while being told does not change who is told of this state", () => {
    const { events, store } = setup();
    const seen: number[] = [];
    const stop = store.subscribe(() => { stop(); });
    store.subscribe(state => seen.push(state));

    events.publish(new Added(1));

    expect(seen).toEqual([1]);
  });

  test("sends to the message bus the input DTO that an event asks for, and nothing for the other events", () => {
    const { events, bus } = setup();
    bus.expect(new SaveTotal(5));
    bus.replyToTheLast(undefined);

    events.publish(new Added(5));
    events.publish(new Saved());

    bus.verify();
  });

  test("tells its subscribers before it sends", () => {
    const sent: unknown[] = [];
    const events = new FrontendEventBus<object>();
    const bus = new InProcessMessageBus();
    const store = createStore(defineStore(0, [on(Saved, { reduce: () => 100, send: state => new SaveTotal(state) })]), { events, bus });
    bus.subscribe(SaveTotal, input => { sent.push([input, store.getState()]); });

    events.publish(new Saved());

    expect(sent).toEqual([[new SaveTotal(0), 100]]);
  });

  test("a subscriber that throws is reported: the other subscribers are told of the state, and the store sends the DTO of the event", async () => {
    const reported: unknown[] = [];
    const { events, bus, store } = setup(error => reported.push(error));
    const seen: number[] = [];
    store.subscribe(() => { throw new Error("view broken"); });
    store.subscribe(state => seen.push(state));
    bus.expect(new SaveTotal(0));
    bus.replyToTheLast(undefined);

    events.publish(new Saved());
    await Promise.resolve();

    expect([seen, reported]).toEqual([[0], [new Error("view broken")]]);
    bus.verify();
  });

  test("reports a DTO that the message bus could not handle", async () => {
    const reported: unknown[] = [];
    const { events } = setup(error => reported.push(error));

    events.publish(new Saved());
    await Promise.resolve();

    expect(reported).toEqual([expect.objectContaining({ message: expect.stringContaining("SaveTotal") as string })]);
  });

  test("reports to the console when nobody said where to report", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { events } = setup();

    events.publish(new Saved());
    await Promise.resolve();

    expect(logged).toHaveBeenCalledOnce();
  });
});
