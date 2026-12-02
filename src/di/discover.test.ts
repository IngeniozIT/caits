import { describe, expect, test } from "vitest";
import { react, share, when } from "../messaging/ContextMap.js";
import { answer } from "../messaging/ErrorResponses.js";
import type { MessageBus } from "../messaging/MessageBus.js";
import { DomainEvent } from "../DomainEvent.js";
import { discover } from "./discover.js";

class AddOutput {}
class AddCommand {}
class AddHandler { execute(_command: AddCommand) { return new AddOutput(); } }
class ListQuery {}
class ListHandler { execute(_query: ListQuery) { return []; } }
class AddForm {}
class Added extends DomainEvent {}
const rules = [when(Added, () => []), share(Added, () => []), react(Added, () => [])];
class NoExecute {}
class NoParameter { execute() { return 1; } }
class TakesText { execute(_text: string) { return 1; } }
class TakesPort { execute(_bus: MessageBus) { return 1; } }

class Unwelcome extends Error {}
class Forgotten extends Error {}
const unwelcome = answer(Unwelcome, () => new Response(null, { status: 403 }));
const forgotten = answer(Forgotten, () => new Response(null, { status: 410 }));

const nothing = { definitions: {}, handlers: {}, controllers: {}, maps: {}, errorResponses: {} };
const root = "../../backend";

describe("discovering the backend", () => {
  test("a handler serves the input DTO that its execute takes, in the context of its folder; what is not a class is left aside", () => {
    const found = discover({
      ...nothing,
      handlers: {
        [`${root}/notes/command/add/add.handler.ts`]: { AddHandler, retries: 2 },
        [`${root}/notes/query/list/list.handler.ts`]: { ListHandler }
      },
      controllers: { [`${root}/notes/command/add/add.form.controller.ts`]: { AddForm, path: "/notes" } }
    });
    expect(found.contexts).toEqual({
      notes: { useCases: [{ input: AddCommand, handler: AddHandler }, { input: ListQuery, handler: ListHandler }], controllers: [AddForm], map: [], answers: [] }
    });
  });

  test("the di.ts of each context gives the function that defines its entries, with its file: that of shared comes first, the others keep their order", () => {
    const [notes, shared, tags] = [() => {}, () => {}, () => {}];
    const found = discover({ ...nothing, definitions: { [`${root}/notes/di.ts`]: notes, [`${root}/shared/di.ts`]: shared, [`${root}/tags/di.ts`]: tags } });
    expect(found.definitions).toEqual([[`${root}/shared/di.ts`, shared], [`${root}/notes/di.ts`, notes], [`${root}/tags/di.ts`, tags]]);
  });

  const diPath = `${root}/notes/di.ts`;
  test.for<[string, unknown, string]>([
    ["a list", [{ key: "clock" }], '[{"key":"clock"}] is not one'],
    ["an object", { clock: "noon" }, '{"clock":"noon"} is not one'],
    ["nothing by default", undefined, "undefined is not one"]
  ])("a di.ts that exports %s is refused when the backend starts: the kernel would lose it without a word", ([, exported, what]) => {
    expect(() => discover({ ...nothing, definitions: { [diPath]: exported } }))
      .toThrow(`${diPath} exports the function that defines the entries of its context, export default (container: Container) => { … }: ${what}`);
  });

  test("each context brings its context map: the events of shared that it hears, and those of its own that it shares or reacts to", () => {
    const found = discover({ ...nothing, maps: { [`${root}/notes/context-map.ts`]: rules } });
    expect(found.contexts).toEqual({ notes: { useCases: [], controllers: [], map: rules, answers: [] } });
    expect(found.contexts.notes.map).toBe(rules);
  });

  const mapPath = `${root}/notes/context-map.ts`;
  test.for<[string, unknown, string]>([
    ["a single line", when(Added, () => []), '{"kind":"hears"} is not a list'],
    ["no default export", undefined, "undefined is not a list"],
    ["a text", ["Stryker was here"], '"Stryker was here" is not a line'],
    ["nothing", [null], "null is not a line"],
    ["a line that is absent", [undefined], "undefined is not a line"],
    ["a line without its event", [{ kind: "shares", events: () => [] }], '{"kind":"shares"} is not a line'],
    ["a line that hears and gives no inputs", [{ kind: "hears", event: Added, events: () => [] }], '{"kind":"hears"} is not a line'],
    ["a line that reacts and gives no inputs", [{ kind: "reacts", event: Added, events: () => [] }], '{"kind":"reacts"} is not a line'],
    ["a line that shares and gives no events", [{ kind: "shares", event: Added, inputs: () => [] }], '{"kind":"shares"} is not a line'],
    ["a line that says neither that it hears, nor that it shares, nor that it reacts", [{ kind: "listens", event: Added, inputs: () => [] }], '{"kind":"listens"} is not a line'],
    ["a line of the frontend, which hears with a boolean", [{ shares: false, event: Added, inputs: () => [] }], '{"shares":false} is not a line']
  ])("a context map that gives %s is refused when the backend starts: the kernel would lose it without a word", ([, map, what]) => {
    expect(() => discover({ ...nothing, maps: { [mapPath]: map as never } }))
      .toThrow(`${mapPath} lists the lines of its context map, export default [when(…), share(…)], made with @ingenioz-it/caits/messaging/ContextMap: ${what}`);
  });

  const answersPath = `${root}/notes/presentation/error-responses.ts`;
  test("the error responses of a context give the lines that its controllers answer with, in their order", () => {
    const lines = [unwelcome, forgotten];
    const found = discover({ ...nothing, errorResponses: { [answersPath]: lines } });
    expect(found.contexts).toEqual({ notes: { useCases: [], controllers: [], map: [], answers: lines } });
    expect(found.contexts.notes.answers).toBe(lines);
  });

  test.for<[string, unknown, string]>([
    ["a single line", unwelcome, "{} is not a list"],
    ["no default export", undefined, "undefined is not a list"],
    ["a text", ["Stryker was here"], '"Stryker was here" is not a line'],
    ["nothing", [null], "null is not a line"],
    ["a line without its error class", [{ response: () => new Response() }], "{} is not a line"],
    ["a line whose error class is a name", [{ error: "Unwelcome", response: () => new Response() }], '{"error":"Unwelcome"} is not a line'],
    ["a line without its response", [{ error: Unwelcome }], "{} is not a line"],
    ["a line whose response is a status", [{ error: Unwelcome, response: 403 }], '{"response":403} is not a line']
  ])("error responses that give %s are refused when the backend starts: the kernel would lose them without a word", ([, lines, what]) => {
    expect(() => discover({ ...nothing, errorResponses: { [answersPath]: lines } }))
      .toThrow(`${answersPath} lists the lines of its error responses, export default [answer(SomeError, error => problem(…))], made with @ingenioz-it/caits/messaging/ErrorResponses: ${what}`);
  });

  test("error responses that answer an error class twice are refused when the backend starts: the first line answers, and the second never would", () => {
    expect(() => discover({ ...nothing, errorResponses: { [answersPath]: [unwelcome, forgotten, answer(Unwelcome, () => new Response())] } }))
      .toThrow(`${answersPath} answers Unwelcome twice, but a context answers an error class once: its first line answers, and the second never would. Keep one line for Unwelcome.`);
  });

  test("the context shared has no context map: it hears no other context", () => {
    expect(() => discover({ ...nothing, maps: { [`${root}/shared/context-map.ts`]: rules } }))
      .toThrow(`the backend context shared hears no other context: it has no context map (${root}/shared/context-map.ts)`);
  });

  const path = `${root}/notes/command/add/add.handler.ts`;
  test.for<[string, new () => unknown]>([
    ["has no execute", NoExecute],
    ["takes no parameter", NoParameter],
    ["takes a text", TakesText],
    ["takes a port, whose value is a token", TakesPort]
  ])("refuses a handler that %s: its execute names no input DTO", ([, handler]) => {
    expect(() => discover({ ...nothing, handlers: { [path]: { handler } } }))
      .toThrow(`${path}: ${handler.name}.execute names no input DTO. Give its parameter the type of the input DTO, the class that the use case receives.`);
  });

  test("refuses a handler file with two classes, or with none", () => {
    expect(() => discover({ ...nothing, handlers: { [path]: { AddHandler, ListHandler } } })).toThrow(`${path} declares one handler (found 2)`);
    expect(() => discover({ ...nothing, handlers: { [path]: { retries: 2 } } })).toThrow(`${path} declares one handler (found 0)`);
  });
});
