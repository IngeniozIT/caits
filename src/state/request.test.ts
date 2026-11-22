import { describe, expect, test } from "vitest";
import { FrontendEventBus } from "../messaging/FrontendEventBus.js";
import { createStore } from "./createStore.js";
import { defineStore, on } from "./defineStore.js";
import { request } from "./request.js";

class Asked {}
class Answered {
  constructor(readonly answer: string) {}
}
type State = { answer: string | undefined };

const setup = () => {
  const events = new FrontendEventBus<object>();
  const store = createStore(defineStore<State>({ answer: "old" }, [
    on(Asked, { reduce: () => ({ answer: undefined }) }),
    on(Answered, { reduce: (_state, event) => ({ answer: event.answer }) })
  ]), { events, bus: { send: () => Promise.resolve(undefined as never) } });
  return { events, store, frontend: { events, store } };
};

describe("request", () => {
  test("publishes the event, then gives the first answer that a later state holds", async () => {
    const { events, frontend } = setup();
    const published: object[] = [];
    events.subscribe(event => published.push(event));

    const answer = request(frontend, new Asked(), state => state.answer);
    expect(published).toEqual([new Asked()]);
    events.publish(new Answered("new"));

    expect(await answer).toBe("new");
  });

  test("stops listening to the store once it has the answer", async () => {
    const { events, store, frontend } = setup();
    const answer = request(frontend, new Asked(), state => state.answer);
    expect(store.subscriberCount()).toBe(1);

    events.publish(new Answered("new"));

    await answer;
    expect(store.subscriberCount()).toBe(0);
  });
});
