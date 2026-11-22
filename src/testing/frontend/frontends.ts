/// <reference path="../../virtual-modules.d.ts" />
import { definitions } from "virtual:kernel/frontend";
import { expect } from "vitest";
import { FrontendEventBus } from "../../messaging/FrontendEventBus.js";
import { createStore } from "../../state/createStore.js";
import type { EventPublisher } from "../../messaging/EventPublisher.js";
import { discoveredFrontends } from "../../di/discoveredFrontends.js";
import { frontendsOn, type Frontends } from "../../di/frontend.js";
import { mountTemplate } from "./marko.js";

type EventOf<F> = F extends { events: EventPublisher<infer E> } ? E : never;
type StoreOf<F> = F extends { store: infer S } ? S : undefined;

/** The frontend of any context of the app: a test does not name its context, which its path gives. */
type AnyFrontend = Frontends[keyof Frontends];

/** The presentation of a context in a test: its frontend, the DTOs that its store sent, and the events that it published. */
export type TestPresentation<F = AnyFrontend> = { events: EventPublisher<EventOf<F>>; store: StoreOf<F>; sent: object[]; published: EventOf<F>[] };

/** The context of each presentation that testPresentation built: globalWith places it under the name of its context. */
const contexts = new WeakMap<object, string>();

/**
 * The frontend context of the test that runs: the one whose folder holds the file of the test, as src/frontend/messages/ holds
 * src/frontend/messages/presentation/view/message-board/MessageBoard.presentation.test.ts. The plugin of the kernel finds the folders.
 */
function contextOfTest(): string {
  const { testPath } = expect.getState();
  const folders = Object.keys(definitions).map(file => file.slice(0, file.lastIndexOf("/") + 1));
  const folder = testPath === undefined ? undefined : folders.find(candidate => testPath.includes(candidate));
  if (folder === undefined) {
    throw new Error(`testPresentation reads the context of its test in the path of the test, but ${testPath ?? "this test"} is in no context of the frontend: the test of a view or of a component lives in its context, in src/frontend/{context}/.`);
  }
  return /([^/]+)\/$/.exec(folder)![1];
}

/**
 * The presentation of the context of the test, as its views and its components get it: its EventPublisher and its store (none, for a
 * context without a store). The context is the one whose folder holds the test: the test names none, and moves with its context. The
 * message bus of the store is a Fake: it records the DTOs it receives in `sent`, and answers nothing. A test publishes the events of the
 * handlers itself. `published` records every event of the bus, in their order: those that the views and the components publish. The
 * context map is left aside: its own test reads what it shares.
 */
export function testPresentation(): TestPresentation {
  const name = contextOfTest();
  const events = new FrontendEventBus<object>();
  const sent: object[] = [];
  const published: object[] = [];
  events.subscribe(event => { published.push(event); });
  const definition = discoveredFrontends.contexts[name].store;
  const store = definition && createStore(definition, { events, bus: { send: (input: object) => { sent.push(input); return Promise.resolve(undefined); } } });
  const presentation = { events, store, sent, published };
  contexts.set(presentation, name);
  return presentation as unknown as TestPresentation;
}

/** A $global as Marko gives it to the views: the address of the page, and the presentation that testPresentation built, as its frontend. */
export function globalWith(presentation: TestPresentation, url = "http://localhost/"): { readonly url: URL } {
  const name = contexts.get(presentation);
  if (name === undefined) throw new Error("globalWith takes the presentation that testPresentation() gives.");
  const $global = { url: new URL(url) };
  frontendsOn($global).set(name, presentation);
  return $global;
}

/**
 * Places a view in the page, with the presentation of the context of the test (testPresentation): the real event bus and store of the
 * context, and the fake message bus, whose DTOs are in `sent`. `url` is the address of the page, `input` the input of the view. It gives
 * the presentation, the $global of the view, and the view: its container, `update(input)` and `destroy()`.
 */
export async function mountView(view: unknown, { input = {}, url }: { readonly input?: object; readonly url?: string } = {}) {
  const presentation = testPresentation();
  const $global = globalWith(presentation, url);
  return { ...presentation, $global, ...await mountTemplate(view, { ...input, $global }) };
}
