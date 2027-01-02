/**
 * What the rules read in a file. An adapter parses the file, then gives its tree to factsOf: the tree of oxc (ESTree) for
 * TypeScript, the tree of Babel for Marko. The two trees differ in a few names only, so one walk reads both.
 */

/**
 * A node of the tree of oxc or of Babel. The nodes have many shapes, and the walk reads the fields of the two trees: they have no type.
 * @typedef {any} Node
 */
/** Each fact that a rule points at has the number of its line in the file, from 1. */
/**
 * An exported name, its kind, the module that it comes from when the file exports it from another one (`export { A } from "./a.js"`,
 * `export * from "./b.js"`), else null, the types that it names when it is a type (`export type A = B | C` names B and C), else none, and
 * its line.
 * @typedef {{ name: string | null; kind: string; from: string | null; types: TypeName[]; line: number }} Export
 */
/**
 * A property of a class: its name, whether it is readonly, and static, its value when it is a string, whether its value is `as const`,
 * the names that its type names, or null when it has no type, and its line.
 * @typedef {{
 *   name: string | null; readonly: boolean; isStatic: boolean; value: string | null; asConst: boolean; types: string[] | null; line: number
 * }} Property
 */
/**
 * A property that the constructor of a class declares with a parameter (`private readonly notes: NoteRepository`), whether it is
 * readonly, the names that its type names, or null when it has no type, and its line.
 * @typedef {{ name: string | null; readonly: boolean; types: string[] | null; line: number }} ParameterProperty
 */
/** A getter of a class, out of the static and the computed ones: its name, and its line. @typedef {{ name: string | null; line: number }} Getter */
/** @typedef {{ name: string | null; text: string }} TypeName a type that a signature names: its name when it is a name (`Note`), and its text */
/**
 * A method of a class, or a property whose value is a function (`execute = async (): Promise<A> => …`), and what it returns: each type of
 * its return type, out of `Promise<…>` and of the unions (`Promise<A | B>` names A and B), or null when it has no return type.
 * @typedef {{ name: string | null; returns: TypeName[] | null; line: number }} Method
 */
/**
 * A class: its name; whether the file exports it, where it declares it, in a list (`export { A }`) or by default; the name of its parent
 * (`Base` for `extends Base` and `extends K.Base`) and the name that its parent starts from (`K` for `extends K.Base`, `Base` for
 * `extends Base`), or null; the interfaces that it implements, its properties, those that its constructor declares with its parameters,
 * its methods, its getters, and its line.
 * @typedef {{
 *   name: string | null; exported: boolean; extends: string | null; extendsRoot: string | null; implements: string[]; properties: Property[];
 *   parameterProperties: ParameterProperty[]; methods: Method[]; getters: Getter[]; line: number
 * }} Class
 */
/**
 * An item of `export default [ … ]`: the names that its chain calls, its text, the name that the first call takes first (`when(Event, …)`
 * takes Event), the class of each `new X(…)` in it, and its line.
 * @typedef {{ chain: string[]; source: string; subject: string | null; constructed: (string | null)[]; line: number }} Item
 */
/**
 * A name that the file imports, the name that the module exports it under (the same name, another one for `import { A as B }`, `default`
 * for a default import, `*` for `import * as K`), the module it comes from, and its line.
 * @typedef {{ name: string; original: string; from: string; line: number }} Imported
 */
/**
 * A call: the name that it calls, the name that its chain starts from (`test` for `test.skip(…)`), the properties that the call reads after
 * that name, up to the call (only and each for `test.only.each(…)`), its arguments that are strings, the name that it takes first
 * (`container.setLazy(Greeter, …)` takes Greeter) or null, the text of what it takes first, and its line.
 * @typedef {{
 *   name: string | null; root: string | null; properties: string[]; args: (string | null)[]; subject: string | null; first: string | null;
 *   line: number
 * }} Call
 */
/**
 * A test: a call of `test` or `it` that takes a function, as `test("adds a note", () => …)` and `test.for(cases)("adds %s", () => …)`; its
 * title when it is a string, else null; the name that each call of its function calls, null for a call of no name; and its line.
 * @typedef {{ title: string | null; calls: (string | null)[]; line: number }} Test
 */
/**
 * A pattern of `import.meta.glob(…)`, which the imports hold too, and the patterns of the same call that start with !, without the !: the
 * files that the call leaves aside.
 * @typedef {{ pattern: string; ignore: string[] }} Glob
 */
/**
 * The lines of the facts that are strings, in the same order: `lines.imports[2]` is the line of `imports[2]`. A tag that Marko finds
 * without an import counts as an import, at the line of the tag.
 * @typedef {{ imports: number[]; constructed: number[]; typeReferences: number[]; objectTypes: number[]; tags: number[]; comments: number[] }} Lines
 */
/**
 * What the rules read in a file: see factsOf.
 * @typedef {{
 *   imports: string[]; imported: Imported[]; exports: Export[]; defaultArray: Item[] | null; defaultFunction: boolean; classes: Class[];
 *   constructed: (string | null)[];
 *   typeReferences: string[]; calls: Call[]; tests: Test[]; objectTypes: string[]; strings: string[]; tags: string[]; globs: Glob[];
 *   stylesheetImports: string[]; comments: string[]; lines: Lines
 * }} Facts
 */
/** A comment that a parser gives apart from the tree: its text, and where it starts in the file. @typedef {{ value: string; start: number }} LooseComment */

/**
 * The number of the line (from 1) of a place in a text, from where the text starts: the offset of a node, or of a match.
 * @param {string} text
 * @returns {(offset: number) => number}
 */
export function linesIn(text) {
  /** @type {number[]} */
  const starts = [0];
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) starts.push(index + 1);
  return offset => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (starts[middle] <= offset) low = middle; else high = middle - 1;
    }
    return low + 1;
  };
}

const SKIPPED_KEYS = new Set(["loc", "range", "start", "end", "extra", "leadingComments", "innerComments", "trailingComments", "comments"]);
const WITH_SOURCE = new Set(["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"]);
/** @type {Record<string, string>} */
const DECLARATION_KINDS = { ClassDeclaration: "class", FunctionDeclaration: "function", TSInterfaceDeclaration: "interface", TSTypeAliasDeclaration: "type", TSEnumDeclaration: "enum" };

/** @type {(node: Node) => string | null} */
const stringOf = node => {
  if ((node?.type === "Literal" || node?.type === "StringLiteral") && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked;
  if (node?.type === "TSAsExpression" || node?.type === "TSLiteralType") return stringOf(node.expression ?? node.literal);
  return null;
};
/** @type {(node: Node) => string | null} */
const nameOf = node => node?.type === "Identifier" ? node.name : node?.type === "MemberExpression" && !node.computed ? node.property.name : null;
/**
 * The name that a callee starts from: `test` for `test.skip`, `test.skipIf(x)`, `test.describe.only`, and the table of a tagged template,
 * ``test.each`a | b` ``.
 * @type {(node: Node) => string | null}
 */
const rootOf = node => {
  while (node?.type === "MemberExpression" || node?.type === "CallExpression" || node?.type === "TaggedTemplateExpression") {
    node = node.type === "MemberExpression" ? node.object : node.type === "TaggedTemplateExpression" ? node.tag : node.callee;
  }
  return node?.type === "Identifier" ? node.name : null;
};
/**
 * The properties that a callee reads after the name that it starts from, up to the call: only and each for `test.only.each`, and for the
 * table of a tagged template, ``test.only.each`a | b` ``.
 * @type {(node: Node) => string[]}
 */
const propertiesOf = node => {
  /** @type {string[]} */
  const names = [];
  if (node?.type === "TaggedTemplateExpression") node = node.tag;
  while (node?.type === "MemberExpression" && !node.computed) {
    names.unshift(node.property.name);
    node = node.object;
  }
  return names;
};
/** Whether a callee is `import.meta.glob`, the import of Vite that loads the files of patterns. @type {(node: Node) => boolean} */
const isGlob = node => node?.type === "MemberExpression" && !node.computed && node.property?.name === "glob" && node.object?.type === "MetaProperty"
  && node.object.meta?.name === "import" && node.object.property?.name === "meta";
/** The name that the module exports for a name that the file imports: its own, default, or * for the whole module. @type {(specifier: Node) => string} */
const originalOf = specifier => specifier.type === "ImportDefaultSpecifier" ? "default" : specifier.type === "ImportNamespaceSpecifier" ? "*"
  : nameOf(specifier.imported) ?? stringOf(specifier.imported) ?? specifier.local.name;
/** @type {(node: Node) => boolean} */
const isFunction = node => node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression";
/** The name of a type, qualified or not: `Note`, `globalThis.Request`. @type {(node: Node) => string} */
const typeNameOf = node => node.type === "TSQualifiedName" ? `${typeNameOf(node.left)}.${typeNameOf(node.right)}` : node.name;
/** @type {(node: Node) => string | null} */
const keyOf = node => node.key?.name ?? stringOf(node.key);

/**
 * The names a call chain calls, from the first: `controller(X).handle(request)` calls controller, handle.
 * @param {Node} node
 * @returns {string[]}
 */
function chainOf(node) {
  /** @type {string[]} */
  const names = [];
  while (node?.type === "CallExpression") {
    if (node.callee.type === "Identifier") return [node.callee.name, ...names];
    if (node.callee.type !== "MemberExpression" || node.callee.computed) return [];
    names.unshift(node.callee.property.name);
    node = node.callee.object;
  }
  return [];
}

/**
 * The name that the first call of a chain takes first: `when(Event, …)` and `controller(X).handle(request)` take Event and X.
 * @param {Node} node
 * @returns {string | null}
 */
function subjectOf(node) {
  while (node?.type === "CallExpression" && node.callee.type === "MemberExpression") node = node.callee.object;
  return node?.type === "CallExpression" && node.arguments[0]?.type === "Identifier" ? node.arguments[0].name : null;
}

/**
 * @param {Node} node
 * @param {(node: Node) => number} lineOf
 * @param {string} text
 * @returns {Export[]}
 */
function exportsOf(node, lineOf, text) {
  const line = lineOf(node);
  const from = stringOf(node.source);
  if (node.type === "ExportDefaultDeclaration") return [{ name: "default", kind: "default", from, types: [], line }];
  if (node.type === "ExportAllDeclaration") return [{ name: node.exported ? nameOf(node.exported) ?? stringOf(node.exported) : "*", kind: "all", from, types: [], line }];
  const { declaration } = node;
  if (!declaration) {
    return node.specifiers.map((/** @type {Node} */ specifier) => ({ name: nameOf(specifier.exported) ?? stringOf(specifier.exported), kind: "specifier", from, types: [], line: lineOf(specifier) }));
  }
  if (declaration.type === "VariableDeclaration") {
    return declaration.declarations.map((/** @type {Node} */ declarator) => ({ name: declarator.id.name, kind: declaration.kind, from, types: [], line: lineOf(declarator) }));
  }
  const types = declaration.type === "TSTypeAliasDeclaration" ? typeNamesOf(declaration.typeAnnotation, text) : [];
  return [{ name: declaration.id?.name, kind: DECLARATION_KINDS[declaration.type] ?? declaration.type, from, types, line }];
}

/** The types that a return type names: those of a union, and the type of a Promise. @type {(type: Node, text: string) => TypeName[]} */
const typeNamesOf = (type, text) => {
  if (type.type === "TSUnionType") return type.types.flatMap((/** @type {Node} */ member) => typeNamesOf(member, text));
  const reference = type.type === "TSTypeReference" && type.typeName.type === "Identifier" ? type.typeName.name : null;
  const [promised, ...others] = (type.typeArguments ?? type.typeParameters)?.params ?? [];
  if (reference === "Promise" && promised && others.length === 0) return typeNamesOf(promised, text);
  return [{ name: reference, text: text.slice(type.start, type.end) }];
};

/** The name that a type or a typeof starts from: K for K.Page. @type {(node: Node) => string | null} */
const firstNameOf = node => node.type === "TSQualifiedName" ? firstNameOf(node.left) : node.name ?? null;
/** The names that a type names, at each depth: the name that each type and each typeof in it starts from. @type {(node: Node) => string[]} */
const namesIn = node => {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(namesIn);
  const own = node.type === "TSTypeReference" ? firstNameOf(node.typeName) : node.type === "TSTypeQuery" ? firstNameOf(node.exprName) : null;
  return [...(own === null ? [] : [own]), ...Object.entries(node).filter(([key]) => !SKIPPED_KEYS.has(key)).flatMap(([, child]) => namesIn(child))];
};
/** The names that the type of a property names, once each, or null when it has no type. @type {(node: Node) => string[] | null} */
const typesOf = node => node.typeAnnotation ? [...new Set(namesIn(node.typeAnnotation))] : null;

/** @type {(node: Node, exported: boolean, lineOf: (node: Node) => number, text: string) => Class} */
const classOf = (node, exported, lineOf, text) => ({
  name: node.id?.name ?? null,
  exported,
  extends: nameOf(node.superClass),
  extendsRoot: rootOf(node.superClass),
  implements: (node.implements ?? []).map((/** @type {Node} */ heritage) => nameOf(heritage.expression)).filter(Boolean),
  properties: node.body.body.filter((/** @type {Node} */ member) => member.type === "PropertyDefinition" || member.type === "ClassProperty").map((/** @type {Node} */ member) => ({
    name: keyOf(member),
    readonly: Boolean(member.readonly),
    isStatic: Boolean(member.static),
    value: stringOf(member.value),
    asConst: member.value?.type === "TSAsExpression" && member.value.typeAnnotation?.typeName?.name === "const",
    types: typesOf(member),
    line: lineOf(member)
  })),
  parameterProperties: node.body.body.filter((/** @type {Node} */ member) => member.kind === "constructor")
    .flatMap((/** @type {Node} */ member) => (member.value ?? member).params)
    .filter((/** @type {Node} */ parameter) => parameter.type === "TSParameterProperty")
    .map((/** @type {Node} */ { parameter, readonly }) => ({
      name: (parameter.left ?? parameter).name ?? null, readonly: Boolean(readonly), types: typesOf(parameter.left ?? parameter), line: lineOf(parameter)
    })),
  methods: node.body.body.filter((/** @type {Node} */ member) => !member.static && !member.computed
    && (((member.type === "MethodDefinition" || member.type === "ClassMethod") && member.kind === "method")
      || ((member.type === "PropertyDefinition" || member.type === "ClassProperty") && isFunction(member.value))))
    .map((/** @type {Node} */ member) => {
      const returnType = (member.value ?? member).returnType?.typeAnnotation;
      return { name: keyOf(member), returns: returnType ? typeNamesOf(returnType, text) : null, line: lineOf(member) };
    }),
  getters: node.body.body.filter((/** @type {Node} */ member) => !member.static && !member.computed
    && (member.type === "MethodDefinition" || member.type === "ClassMethod") && member.kind === "get")
    .map((/** @type {Node} */ member) => ({ name: keyOf(member), line: lineOf(member) })),
  line: lineOf(node)
});

/**
 * The text of each <style> block of a Marko template (`<style>`, `<style.scss>`), and the line where its text starts.
 * @param {Node} node the tree of the template, or a node of it
 * @returns {{ css: string; line: number }[]}
 */
export function stylesOf(node) {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(stylesOf);
  const texts = node.type === "MarkoTag" && node.name?.value === "style" ? (node.body?.body ?? []).filter((/** @type {Node} */ child) => child.type === "MarkoText") : [];
  const own = texts.length > 0 ? [{ css: texts.map((/** @type {Node} */ child) => child.value).join(""), line: texts[0].loc.start.line }] : [];
  return [...own, ...Object.entries(node).filter(([key]) => !SKIPPED_KEYS.has(key)).flatMap(([, child]) => stylesOf(child))];
}

/**
 * - imports: every module the file imports or re-exports, dynamic imports included, and each pattern of an `import.meta.glob(…)`;
 * - imported: each name that the file imports, with the name that its module exports, and its module;
 * - exports: each exported name, with its kind (class, interface, type, const, function, enum, specifier, default, all), and the module that
 *   it comes from when the file exports it from another one;
 * - defaultArray: the items of `export default [ … ]`, with the calls of each item (`when(X, …)` calls when), the name that the first
 *   call takes first (X), and the classes that the item builds, or null;
 * - defaultFunction: whether the file exports a function by default (`export default (container: Container) => { … }`);
 * - classes: the classes, whether the file exports them, what they extend and implement, their properties, those that their constructor
 *   declares with its parameters, and the names that the type of each one names, the return types of their methods (a property whose
 *   value is a function counts as one), and their getters;
 * - constructed: the class of each `new X(…)`;
 * - typeReferences: the name of each type that the file names (`Note`, `globalThis.Request`), its arguments too (`Map<string, Note>` names Map
 *   and Note);
 * - calls: each call, with the properties that it reads after the name that it starts from, the value of its arguments that are strings
 *   (null for the others), and what it takes first: its name when it is a name, and its text;
 * - tests: each test (see Test), with its title, the name that each call of its function calls, and its line;
 * - objectTypes: the value of each `type: "…"` of an object literal;
 * - strings: every string of the code (comments and import paths aside: those of the imports, of `import(…)`, of the types that import, and
 *   the patterns of `import.meta.glob(…)`);
 * - tags: the name of each Marko tag (Marko only);
 * - globs: each pattern of an `import.meta.glob(…)`, with the patterns that its call leaves aside (!…);
 * - stylesheetImports: the imports of the stylesheets of the file, which imports holds too (a stylesheet, and a <style> block of Marko);
 * - comments: the text of each comment: those that the parser gives, those that the tree holds, and the comments of a Marko template;
 * - lines: the line of each import, `new`, type that the file names, `type: "…"`, tag and comment. The facts that are objects have their own line.
 * A node of oxc has its offset in the text (start); a node of Babel has its line too (loc), which counts from the first line of the file.
 * @param {Node} program
 * @param {string} text
 * @param {LooseComment[]} [comments] the comments that the parser gives apart from the tree (oxc)
 * @returns {Facts}
 */
export function factsOf(program, text, comments = []) {
  const lineAt = linesIn(text);
  /** @type {(node: Node) => number} */
  const lineOf = node => node.loc?.start?.line ?? lineAt(node.start ?? 0);
  /** @type {Facts} */
  const facts = {
    imports: [], imported: [], exports: [], defaultArray: null, defaultFunction: false, classes: [], constructed: [], typeReferences: [], calls: [], tests: [],
    objectTypes: [], strings: [],
    tags: [], globs: [], stylesheetImports: [], comments: comments.map(({ value }) => value),
    lines: { imports: [], constructed: [], typeReferences: [], objectTypes: [], tags: [], comments: comments.map(({ start }) => lineAt(start)) }
  };
  /** @type {(source: string, node: Node) => void} */
  const addImport = (source, node) => {
    facts.imports.push(source);
    facts.lines.imports.push(lineOf(node));
  };
  const seenComments = new WeakSet();
  const exportedClasses = new WeakSet();
  /** The names that the file exports in a list (`export { A }`), or by default (`export default A`): the classes of these names are exported. @type {Set<string | null>} */
  const listed = new Set();
  const seen = new WeakSet();
  /** The node of a path that the file imports is no string of its code: the walk does not visit it. @type {(node: Node) => void} */
  const asPath = node => {
    for (const part of [node, node?.literal, ...(node?.quasis ?? [])]) if (part && typeof part === "object") seen.add(part);
  };
  /** @type {{ node: Node; item: Item }[]} */
  const items = [];
  /** Each test, with the function that it runs. @type {{ body: Node; test: Test }[]} */
  const tests = [];

  /** @param {Node} node */
  const visit = node => {
    if (WITH_SOURCE.has(node.type)) {
      const source = stringOf(node.source);
      if (source !== null) addImport(source, node);
      if (source !== null && node.type === "ImportDeclaration") {
        for (const specifier of node.specifiers) facts.imported.push({ name: specifier.local.name, original: originalOf(specifier), from: source, line: lineOf(specifier) });
      }
    }
    if (node.type === "TSImportType") {
      const source = stringOf(node.source ?? node.argument);
      if (source !== null) addImport(source, node);
      asPath(node.source ?? node.argument);
    }
    if (node.type === "CallExpression" && node.callee.type === "Import") {
      const source = stringOf(node.arguments[0]);
      if (source !== null) addImport(source, node);
      asPath(node.arguments[0]);
    }
    if (node.type === "CallExpression" && isGlob(node.callee)) {
      const [first] = node.arguments;
      /** @type {Node[]} */
      const parts = first?.type === "ArrayExpression" ? first.elements : [first];
      const patterns = parts.map(stringOf).filter(/** @returns {pattern is string} */ pattern => pattern !== null);
      const ignore = patterns.filter(pattern => pattern.startsWith("!")).map(pattern => pattern.slice(1));
      for (const pattern of patterns.filter(each => !each.startsWith("!"))) {
        addImport(pattern, node);
        facts.globs.push({ pattern, ignore });
      }
      for (const part of parts) asPath(part);
    }
    if (node.type === "ExportNamedDeclaration" || node.type === "ExportDefaultDeclaration" || node.type === "ExportAllDeclaration") {
      facts.exports.push(...exportsOf(node, lineOf, text));
      if (node.declaration?.type === "ClassDeclaration") exportedClasses.add(node.declaration);
      if (node.type === "ExportNamedDeclaration" && !node.source && !node.declaration) {
        for (const specifier of node.specifiers) listed.add(nameOf(specifier.local));
      }
      if (node.type === "ExportDefaultDeclaration" && node.declaration.type === "Identifier") listed.add(node.declaration.name);
      if (node.type === "ExportDefaultDeclaration" && (isFunction(node.declaration) || node.declaration.type === "FunctionDeclaration")) facts.defaultFunction = true;
      if (node.type === "ExportDefaultDeclaration" && node.declaration.type === "ArrayExpression") {
        facts.defaultArray = node.declaration.elements.map((/** @type {Node} */ element) => {
          /** @type {Item} */
          const item = {
            chain: chainOf(element), source: element ? text.slice(element.start, element.end).replace(/\s+/g, " ") : "", subject: subjectOf(element), constructed: [],
            line: lineOf(element ?? node)
          };
          if (element) items.push({ node: element, item });
          return item;
        });
      }
    }
    if (node.type === "ClassDeclaration") facts.classes.push(classOf(node, exportedClasses.has(node), lineOf, text));
    if (node.type === "NewExpression") {
      facts.constructed.push(nameOf(node.callee));
      facts.lines.constructed.push(lineOf(node));
      for (const { node: element, item } of items) if (element.start <= node.start && node.end <= element.end) item.constructed.push(nameOf(node.callee));
    }
    if (node.type === "TSTypeReference") {
      facts.typeReferences.push(typeNameOf(node.typeName));
      facts.lines.typeReferences.push(lineOf(node));
    }
    if (node.type === "CallExpression") {
      const [first] = node.arguments;
      const name = nameOf(node.callee);
      const root = rootOf(node.callee);
      facts.calls.push({
        name, root, properties: propertiesOf(node.callee), args: node.arguments.map(stringOf),
        subject: first?.type === "Identifier" ? first.name : null, first: first ? text.slice(first.start, first.end) : null, line: lineOf(node)
      });
      for (const { body, test } of tests) if (body.start <= node.start && node.end <= body.end) test.calls.push(name);
      const body = root === "test" || root === "it" ? node.arguments.find(isFunction) : undefined;
      if (body) {
        /** @type {Test} */
        const test = { title: stringOf(first), calls: [], line: lineOf(node) };
        facts.tests.push(test);
        tests.push({ body, test });
      }
    }
    if (node.type === "ObjectExpression") {
      for (const property of node.properties) {
        const type = stringOf(property.value);
        if ((property.type === "Property" || property.type === "ObjectProperty") && !property.computed && keyOf(property) === "type" && type !== null) {
          facts.objectTypes.push(type);
          facts.lines.objectTypes.push(lineOf(node));
        }
      }
    }
    if ((node.type === "Literal" || node.type === "StringLiteral") && typeof node.value === "string") facts.strings.push(node.value);
    if (node.type === "TemplateElement") facts.strings.push(node.value.cooked);
    const tag = node.type === "MarkoTag" ? stringOf(node.name) : null;
    if (tag !== null) {
      facts.tags.push(tag);
      facts.lines.tags.push(lineOf(node));
    }
    // Babel hangs the comments on the nodes next to them, a comment on two nodes at times; a comment of a Marko template is a node.
    for (const comment of [node.leadingComments, node.innerComments, node.trailingComments].flat()) {
      if (comment && !seenComments.has(comment)) {
        seenComments.add(comment);
        facts.comments.push(comment.value);
        facts.lines.comments.push(lineOf(comment));
      }
    }
    if (node.type === "MarkoComment") {
      facts.comments.push(node.value);
      facts.lines.comments.push(lineOf(node));
    }
  };

  /** @type {(node: Node, parentType?: string, key?: string) => void} */
  const walk = (node, parentType = "", key = "") => {
    if (!node || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) walk(item, parentType, key);
      return;
    }
    if (key === "source" && WITH_SOURCE.has(parentType)) return;
    if (typeof node.type === "string") visit(node);
    for (const [childKey, child] of Object.entries(node)) {
      if (!SKIPPED_KEYS.has(childKey)) walk(child, node.type, childKey);
    }
  };

  walk(program);
  for (const declared of facts.classes) if (declared.name !== null && listed.has(declared.name)) declared.exported = true;
  return facts;
}
