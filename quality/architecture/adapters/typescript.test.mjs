import { describe, expect, test } from "vitest";
import { readTypeScript } from "./typescript.mjs";

/** A file whose constructs are each on a line of its own, after a line of letters that UTF-8 writes on several bytes. */
const TEXT = `// É, ñ, 😀: the lines count characters, not bytes
import { Port } from "#context/domain/port/clock/Clock.js";
export const LIMIT = 3;
/* eslint-disable */
export class Adapter implements Port {
  readonly type = "notes.loaded" as const;
  run() { return new Date(); }
}
export default [
  bind(Port).to(Adapter),
  { type: "notes.asked" }
];
test.skip(() => import("./lazy.js"));
`;

describe("readTypeScript", () => {
  test.for(/** @type {[string, (facts: ReturnType<typeof readTypeScript>) => unknown, unknown][]} */ ([
    ["each import", facts => facts.imports.map((specifier, index) => [specifier, facts.lines.imports[index]]), [["#context/domain/port/clock/Clock.js", 2], ["./lazy.js", 13]]],
    ["each imported name", facts => facts.imported, [{ name: "Port", original: "Port", from: "#context/domain/port/clock/Clock.js", line: 2 }]],
    ["each export", facts => facts.exports.map(({ name, line }) => [name, line]), [["LIMIT", 3], ["Adapter", 5], ["default", 9]]],
    ["each comment", facts => facts.comments.map((comment, index) => [comment.trim(), facts.lines.comments[index]]), [["É, ñ, 😀: the lines count characters, not bytes", 1], ["eslint-disable", 4]]],
    ["each class and its properties", facts => facts.classes.map(({ name, line, properties }) => [name, line, properties.map(property => [property.name, property.line])]), [["Adapter", 5, [["type", 6]]]]],
    ["each new", facts => facts.constructed.map((name, index) => [name, facts.lines.constructed[index]]), [["Date", 7]]],
    ["each item of the default list", facts => facts.defaultArray?.map(({ source, line }) => [source, line]), [["bind(Port).to(Adapter)", 10], ['{ type: "notes.asked" }', 11]]],
    ["each type of an object", facts => facts.objectTypes.map((type, index) => [type, facts.lines.objectTypes[index]]), [["notes.asked", 11]]],
    ["each call", facts => facts.calls.filter(({ name }) => name === "skip").map(({ root, line }) => [root, line]), [["test", 13]]]
  ]))("gives the line of %s", ([, read, expected]) => {
    expect(read(readTypeScript("src/backend/notes/infra/clock/adapter.ts", TEXT))).toEqual(expected);
  });

  test("gives the properties that the constructor of a class declares with its parameters, whether each one is readonly, and the names that its type names", () => {
    const facts = readTypeScript("src/backend/notes/command/add-note/add-note.handler.ts", `export class AddNoteHandler {
  constructor(
    private readonly notes: NoteRepository,
    protected clock: Clock,
    readonly limit = 3,
    plain: number
  ) {}
}
export class Other {}
`);

    expect(facts.classes.map(({ name, parameterProperties }) => [name, parameterProperties])).toEqual([
      ["AddNoteHandler", [
        { name: "notes", readonly: true, types: ["NoteRepository"], line: 3 },
        { name: "clock", readonly: false, types: ["Clock"], line: 4 },
        { name: "limit", readonly: true, types: null, line: 5 }
      ]],
      ["Other", []]
    ]);
  });

  test("gives whether each property is static, and the names that its type names, at each depth and once each, or null without a type", () => {
    const facts = readTypeScript("src/frontend/notes/event/NotesLoaded.ts", `export class NotesLoaded {
  readonly type = "notes.loaded" as const;
  readonly page: K.Page;
  readonly shape: { readonly labels: readonly Label[]; readonly last: Label; readonly first: Settings["first"] };
  readonly of: ReturnType<typeof Page.of>;
  readonly count: number;
  static readonly LIMIT = 10;
}
`);

    expect(facts.classes[0].properties.map(({ name, isStatic, types }) => [name, isStatic, types])).toEqual([
      ["type", false, null], ["page", false, ["K"]], ["shape", false, ["Label", "Settings"]], ["of", false, ["ReturnType", "Page"]], ["count", false, []],
      ["LIMIT", true, null]
    ]);
  });

  test("gives the getters of a class, out of the static and the computed ones", () => {
    const facts = readTypeScript("src/frontend/notes/event/NotesLoaded.ts", `export class NotesLoaded {
  get first(): string { return ""; }
  static get none(): number { return 0; }
  get [Symbol.toStringTag](): string { return ""; }
  set last(value: string) {}
  count(): number { return 0; }
}
`);

    expect(facts.classes[0].getters).toEqual([{ name: "first", line: 2 }]);
  });

  test("gives what each call takes first: its name when it is a name, and its text", () => {
    const facts = readTypeScript("src/backend/notes/di.ts", `export default (container: Container) => {
  container.setAlias(NoteRepository, InMemoryNoteRepository);
  container.setLazy(keys[0], () => 1);
  container.get();
};
`);

    expect(facts.calls.map(({ name, subject, first, line }) => [name, subject, first, line])).toEqual([
      ["setAlias", "NoteRepository", "NoteRepository", 2], ["setLazy", null, "keys[0]", 3], ["get", null, null, 4]
    ]);
  });

  test.for(/** @type {[string, string, boolean][]} */ ([
    ["an arrow function", "export default (container: Container) => {};\n", true],
    ["a function", "export default function (container: Container) {}\n", true],
    ["a function with a name", "export default function define(container: Container) {}\n", true],
    ["a list", "export default [];\n", false],
    ["a name", "const define = () => {};\nexport default define;\n", false],
    ["a function that it exports by a name", "export const define = () => {};\n", false]
  ]))("says whether the file exports a function by default: %s", ([, text, exported]) => {
    expect(readTypeScript("src/backend/notes/di.ts", text).defaultFunction).toBe(exported);
  });

  test("gives the name of each type that the file names, qualified or not, its arguments too, and its line", () => {
    const facts = readTypeScript("src/backend/notes/command/add-note/add-note.http.controller.ts", `const a: Request = x;
let b: globalThis.Request | Map<string, Note>;
function c(d: A.B.C): void {}
`);

    expect(facts.typeReferences.map((name, index) => [name, facts.lines.typeReferences[index]])).toEqual([["Request", 1], ["globalThis.Request", 2], ["Map", 2], ["Note", 2], ["A.B.C", 3]]);
  });

  test("gives the name that the module exports for each import: its own name, default, or * for the whole module", () => {
    const facts = readTypeScript("src/backend/notes/infra/clock/adapter.ts", 'import A, { B as C, "d-e" as F } from "./x.js";\nimport * as N from "./n.js";\n');

    expect(facts.imported.map(({ name, original }) => [name, original])).toEqual([["A", "default"], ["C", "B"], ["F", "d-e"], ["N", "*"]]);
  });

  test("gives the module that an export takes its name from, or null for a name of the file", () => {
    const facts = readTypeScript("src/backend/notes/command/add-note/add-note.dto.ts", 'export { A } from "./a.js";\nexport * from "./b.js";\nexport class C {}\nconst d = 1;\nexport { d };\n');

    expect(facts.exports.map(({ name, kind, from }) => [name, kind, from])).toEqual([["A", "specifier", "./a.js"], ["*", "all", "./b.js"], ["C", "class", null], ["d", "specifier", null]]);
  });

  test("gives the types that an exported type names, those of its union, and none for the other exports", () => {
    const facts = readTypeScript("src/backend/notes/command/add-note/add-note.dto.ts", "export class A {}\nexport class B {}\nexport type AOrB = A | B;\n");

    expect(facts.exports.map(({ name, types }) => [name, types])).toEqual([["A", []], ["B", []], ["AOrB", [{ name: "A", text: "A" }, { name: "B", text: "B" }]]]);
  });

  test("a class that a list exports, or that the file exports by default, is exported", () => {
    const facts = readTypeScript("src/backend/notes/command/add-note/add-note.http.controller.ts", "class A {}\nclass B {}\nclass C {}\nexport { A as D };\nexport default B;\n");

    expect(facts.classes.map(({ name, exported }) => [name, exported])).toEqual([["A", true], ["B", true], ["C", false]]);
  });

  test("gives what the parent of a class is, and the name that it starts from: the namespace of K.Base, or the name itself", () => {
    const facts = readTypeScript("src/backend/notes/command/add-note/add-note.http.controller.ts", "class A extends Base {}\nclass B extends K.Base {}\nclass C extends mixin(Base) {}\nclass D {}\n");

    expect(facts.classes.map(({ name, extends: parent, extendsRoot }) => [name, parent, extendsRoot])).toEqual([["A", "Base", "Base"], ["B", "Base", "K"], ["C", null, "mixin"], ["D", null, null]]);
  });

  test("a property whose value is a function is a method of the class, with its return type", () => {
    const facts = readTypeScript("src/backend/notes/command/add-note/add-note.handler.ts", "class A {\n  execute = async (): Promise<B> => new B();\n  run = function (): C { return new C(); };\n  limit = 3;\n}\n");

    expect(facts.classes[0].methods.map(({ name, returns, line }) => [name, returns?.map(({ name: type }) => type), line])).toEqual([["execute", ["B"], 2], ["run", ["C"], 3]]);
  });

  test("gives the properties that each call reads after the name that it starts from, up to the call", () => {
    const facts = readTypeScript("src/backend/notes/domain/entity/Note.test.ts", 'test.only.each([1])("a", () => {});\ntest.extend({}).skip("b", () => {});\nrun();\n');

    expect(facts.calls.map(({ name, root, properties }) => [name, root, properties])).toEqual([
      [null, "test", []], ["each", "test", ["only", "each"]], ["skip", "test", ["skip"]], ["extend", "test", ["extend"]], ["run", "run", []]
    ]);
  });

  test("gives each test that runs a function, in a describe or not, with its title, the names that its function calls, and its line", () => {
    const facts = readTypeScript("src/backend/notes/command/add-note/add-note.application.test.ts", `prepare();
describe("notes", () => {
  test("adds a note", async ({ app }) => {
    await app.send(new A());
    await applicationScenario(app).givenTheDto(new B());
  });
  test.for([1, 2])("adds %i notes", ({ app }) => applicationScenario(app));
});
test.each([1])(\`adds \${"a"} note\`, { timeout: 1 }, function () { (() => run)()(); });
test(titleOf("a"), () => run());
test("has no function");
test.extend({ app: async ({}, use) => use(1) });
after();
`);

    expect(facts.tests).toEqual([
      { title: "adds a note", calls: ["send", "givenTheDto", "applicationScenario"], line: 3 },
      { title: "adds %i notes", calls: ["applicationScenario"], line: 7 },
      { title: null, calls: [null, null], line: 9 },
      { title: null, calls: ["run"], line: 10 }
    ]);
  });

  test("an import.meta.glob imports each pattern that it takes, at its line, and leaves aside the files of its patterns that start with !", () => {
    const facts = readTypeScript("src/frontend/notes/presentation/view/notes-block/notes.ts", 'const a = import.meta.glob("./*.ts");\nconst b = import.meta.glob(["/src/backend/*/infra/**/*.ts", "!**/*.test.ts"], { eager: true });\n');

    expect(facts.imports.map((specifier, index) => [specifier, facts.lines.imports[index]])).toEqual([["./*.ts", 1], ["/src/backend/*/infra/**/*.ts", 2]]);
    expect(facts.globs).toEqual([{ pattern: "./*.ts", ignore: [] }, { pattern: "/src/backend/*/infra/**/*.ts", ignore: ["**/*.test.ts"] }]);
  });

  test("the strings of the code leave the paths of the imports aside: those of import(), of the types that import, and of the globs", () => {
    const facts = readTypeScript("src/backend/notes/infra/clock/adapter.ts", 'import "./a.js";\nconst b = import("./b.js");\ntype C = typeof import("./c.js");\nconst d = import.meta.glob("./d/*.ts");\nconst e = "e";\n');

    expect(facts.strings).toEqual(["e"]);
  });

  test.for(["notes.mts", "notes.cts", "notes.tsx", "notes.jsx", "notes.js", "notes.mjs"])("reads %s, a file of TypeScript or JavaScript of another kind", file => {
    expect(readTypeScript(`src/frontend/notes/presentation/view/notes-block/${file}`, 'import "#frontend/users/presentation/store/usersStore.js";\nexport const a = 1;\n').imports)
      .toEqual(["#frontend/users/presentation/store/usersStore.js"]);
  });
});
