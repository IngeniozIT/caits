import type { EventSubscriber } from "../messaging/EventSubscriber.js";
import type { MessageBus } from "../messaging/MessageBus.js";
import { reportToConsole, type ReportError } from "../messaging/ReportError.js";
import type { StoreDefinition } from "./defineStore.js";

export interface Store<S> {
  getState(): S;
  subscribe(listener: (state: S) => void): () => void;
  subscriberCount(): number;
}

export type StoreLinks = {
  events: EventSubscriber<object>;
  bus: MessageBus;
  reportError?: ReportError;
};

/**
 * The store gets the events that its lines read, from the event bus of the page: it keeps the state that the views subscribe to, and
 * sends the input DTOs that the events ask for. An event that no line reads changes nothing, and tells no subscriber. A subscriber that
 * throws is reported: the others are told of the state, and the store sends the DTOs all the same.
 */
export function createStore<S>({ initialState, lines }: StoreDefinition<S>, { events, bus, reportError = reportToConsole }: StoreLinks): Store<S> {
  let state = initialState;
  const listeners = new Set<(state: S) => void>();
  events.subscribe(event => {
    const inputs: object[] = [];
    let read = false;
    for (const line of lines) {
      const answer = line.answer(state, event);
      if (answer === undefined) continue;
      read = true;
      state = answer.state;
      if (answer.input) inputs.push(answer.input);
    }
    if (!read) return;
    for (const listener of [...listeners]) {
      try {
        listener(state);
      } catch (error) {
        reportError(error);
      }
    }
    for (const input of inputs) bus.send(input).catch(reportError);
  });
  return {
    getState: () => state,
    subscriberCount: () => listeners.size,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }
  };
}
