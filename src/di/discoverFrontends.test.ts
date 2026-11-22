import { describe, expect, test } from "vitest";
import { share, when } from "../messaging/FrontendContextMap.js";
import { defineStore } from "../state/defineStore.js";
import { discoverFrontends } from "./discoverFrontends.js";

class AddCommand {}
class AddedNote {}
class AddHandler { execute(_command: AddCommand) {} }
class ListQuery {}
class ListHandler { execute(_query: ListQuery) {} }
const notesStore = defineStore({}, []);
const otherStore = defineStore({}, []);
const define = () => {};

const root = "../../frontend";
const nothing = { definitions: {}, handlers: {}, stores: {}, maps: {} };
const notes = { definitions: { [`${root}/notes/di.ts`]: define }, stores: { [`${root}/notes/presentation/store/notesStore.ts`]: notesStore } };
const notesContext = { useCases: [], store: undefined, map: [] };

describe("discovering the frontend", () => {
  test("a context has its di.ts and its store, and a handler serves the input DTO that its execute takes; what is not a class is left aside", () => {
    const found = discoverFrontends({
      ...nothing,
      ...notes,
      handlers: {
        [`${root}/notes/command/add/add.handler.ts`]: { AddHandler, retries: 2 },
        [`${root}/notes/query/list/list.handler.ts`]: { ListHandler }
      }
    });
    expect(found).toEqual({
      definitions: [[`${root}/notes/di.ts`, define]],
      contexts: { notes: { store: notesStore, map: [], useCases: [{ input: AddCommand, handler: AddHandler }, { input: ListQuery, handler: ListHandler }] } }
    });
    expect(found.contexts.notes.store).toBe(notesStore);
  });

  test("each context takes the store of its own folder", () => {
    const found = discoverFrontends({
      ...nothing,
      definitions: { [`${root}/notes/di.ts`]: define, [`${root}/alerts/di.ts`]: define },
      stores: { [`${root}/notes/presentation/store/notesStore.ts`]: notesStore, [`${root}/alerts/presentation/store/alertsStore.ts`]: otherStore }
    });
    expect(found.contexts.notes.store).toBe(notesStore);
    expect(found.contexts.alerts.store).toBe(otherStore);
  });

  test("a context without a use case may have no store: its views and its components publish events, and read no state", () => {
    expect(discoverFrontends({ ...nothing, definitions: notes.definitions }).contexts).toEqual({ notes: notesContext });
  });

  test("the di.ts of shared comes first: a context reads the entries of shared", () => {
    const shared = () => {};
    const found = discoverFrontends({ ...nothing, definitions: { [`${root}/notes/di.ts`]: define, [`${root}/shared/di.ts`]: shared } });
    expect(found.definitions).toEqual([[`${root}/shared/di.ts`, shared], [`${root}/notes/di.ts`, define]]);
  });

  test("a di.ts that exports no function is refused when the frontend starts: the kernel would lose its entries without a word", () => {
    expect(() => discoverFrontends({ ...nothing, definitions: { [`${root}/notes/di.ts`]: [] } }))
      .toThrow(`${root}/notes/di.ts exports the function that defines the entries of its context, export default (container: Container) => { … }: [] is not one`);
  });

  test.for<[string, unknown, string]>([
    ["an object with the state and reduce", { initialState: {}, reduce: () => ({}) }, '{"initialState":{}} is not one'],
    ["nothing", undefined, "undefined is not one"]
  ])("a store file that exports %s is refused when the frontend starts: the kernel would lose the store without a word", ([, store, what]) => {
    const path = `${root}/notes/presentation/store/notesStore.ts`;
    expect(() => discoverFrontends({ ...nothing, ...notes, stores: { [path]: store } }))
      .toThrow(`${path} exports the store of its context, export default defineStore<State>(initialState, [on(Event, { reduce, send })]): ${what}`);
  });

  test("a context with two stores is refused", () => {
    const stores = { [`${root}/notes/presentation/store/aStore.ts`]: notesStore, [`${root}/notes/presentation/store/bStore.ts`]: otherStore };
    expect(() => discoverFrontends({ ...nothing, definitions: notes.definitions, stores })).toThrow("the frontend notes declares one store at most in presentation/store/ (found 2)");
  });

  test("a context with use cases and no store is refused: the store sends their input DTOs", () => {
    const handler = `${root}/notes/query/list/list.handler.ts`;
    expect(() => discoverFrontends({ ...nothing, definitions: notes.definitions, handlers: { [handler]: { ListHandler } } }))
      .toThrow("the frontend notes has use cases, but no store to send their input DTOs: it declares one in presentation/store/");
  });

  test("a context takes the context map of its folder: the events of shared that it hears, and those of its own that it shares", () => {
    const map = [when(AddedNote, () => []), share(AddedNote, () => [])];
    const found = discoverFrontends({ ...nothing, ...notes, maps: { [`${root}/notes/context-map.ts`]: map } });
    expect(found.contexts.notes.map).toBe(map);
  });

  const mapPath = `${root}/notes/context-map.ts`;
  test.for<[string, unknown, string]>([
    ["a single line", when(AddedNote, () => []), '{"shares":false} is not a list'],
    ["a text", ["Stryker was here"], '"Stryker was here" is not a line'],
    ["nothing", [undefined], "undefined is not a line"],
    ["a line without its event", [{ shares: false, events: () => [] }], '{"shares":false} is not a line'],
    ["a line that says neither that it hears nor that it shares", [{ event: AddedNote, events: () => [] }], "{} is not a line"],
    ["a line of the backend, which gives inputs", [{ shares: false, event: AddedNote, inputs: () => [] }], '{"shares":false} is not a line']
  ])("a context map that gives %s is refused when the frontend starts: the kernel would lose it without a word", ([, map, what]) => {
    expect(() => discoverFrontends({ ...nothing, ...notes, maps: { [mapPath]: map as never } }))
      .toThrow(`${mapPath} lists the lines of its context map, export default [when(…), share(…)], made with @ingenioz-it/caits/messaging/FrontendContextMap: ${what}`);
  });

  test("a context map of a folder without a di.ts is refused", () => {
    expect(() => discoverFrontends({ ...nothing, maps: { [`${root}/ghost/context-map.ts`]: [] } })).toThrow(`${root}/ghost/context-map.ts belongs to a frontend without a di.ts`);
  });

  test("the context shared has no context map: it hears no other context", () => {
    expect(() => discoverFrontends({ ...nothing, definitions: { [`${root}/shared/di.ts`]: define }, maps: { [`${root}/shared/context-map.ts`]: [] } }))
      .toThrow(`the frontend context shared hears no other context: it has no context map (${root}/shared/context-map.ts)`);
  });

  test("a handler of a folder without a di.ts is refused", () => {
    expect(() => discoverFrontends({ ...nothing, handlers: { [`${root}/ghost/query/list/list.handler.ts`]: { ListHandler } } }))
      .toThrow(`${root}/ghost/query/list/list.handler.ts belongs to a frontend without a di.ts`);
  });

  test("a handler needs an input DTO, which its execute takes, and a single class", () => {
    const handler = `${root}/notes/query/list/list.handler.ts`;
    class Untyped { execute(_query: unknown) {} }
    expect(() => discoverFrontends({ ...nothing, ...notes, handlers: { [handler]: { Untyped } } }))
      .toThrow(`${handler}: Untyped.execute names no input DTO. Give its parameter the type of the input DTO, the class that the use case receives.`);
    expect(() => discoverFrontends({ ...nothing, ...notes, handlers: { [handler]: { ListHandler, AddHandler } } }))
      .toThrow(`${handler} declares one handler (found 2)`);
  });
});
