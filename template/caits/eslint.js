import js from "@eslint/js";
import { join } from "node:path";
import tseslint from "typescript-eslint";
import { writeRouteTypes } from "@ingenioz-it/caits/quality/route-types";

/** Why z.object is refused, and what reads instead. */
const ZOD_OBJECT = "z.object drops the keys that it does not know, without an error: use z.strictObject for what a person or the app writes, which refuses them, and z.looseObject for what another program writes, which keeps them";

/** Why a test that runs in the process reads no time. */
const NO_TIME = "a test that runs in the process waits for no time: flushPromises waits for the promises, and a FakeScheduler moves the time of the code that waits (@ingenioz-it/caits/testing/…); only the test of a real adapter, which meets another program, the disk or the network, waits for an event of it, with a limit";

/** The rules that keep the time of the computer out of a test that runs in the process. */
const NO_TIME_RULES = {
  "no-restricted-globals": ["error", ...["setTimeout", "setInterval", "setImmediate"].map(name => ({ name, message: NO_TIME }))],
  "no-restricted-properties": ["error", ...[["Date", "now"], ["performance", "now"]].map(([object, property]) => ({ object, property, message: NO_TIME }))],
  "no-restricted-imports": ["error", { paths: ["node:timers", "node:timers/promises", "timers", "timers/promises"].map(name => ({ name, message: NO_TIME })) }],
  "no-restricted-syntax": ["error", { selector: "NewExpression[callee.name='Date'][arguments.length=0], CallExpression[callee.name='Date']", message: NO_TIME }]
};

/** This file is in quality/caits/: the root of the project is two folders up. */
const root = join(import.meta.dirname, "../..");

// The lint checks the types of the handlers of the routes, which use the global `Run` of @marko/run: its types are in
// .marko-run/routes.d.ts, which git ignores. They are written again first, so that they exist, also in a new clone, and follow the routes.
await writeRouteTypes(root);

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**", ".marko-run/**", "tmp/**", "coverage/**", "reports/**", "quality/**/*.{js,mjs}", "**/*.marko"] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    // The code turns off no rule: a comment such as eslint-disable has no effect. An exception lives in quality/eslint.config.js, for the
    // files that need it (the architecture rule exceptions-in-quality refuses the comment itself).
    linterOptions: { noInlineConfig: true },
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: root } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "error",
      "no-empty-pattern": ["error", { allowObjectPatternsAsParameters: true }]
    }
  },
  // The code of the app gives no type to a value with `as`: `as` checks nothing, and a value that comes from out of the app (a body, a
  // file, the answer of another program) may hold anything. Zod reads it, checks it, and gives its type. z.object drops the keys that it
  // does not know without an error, as a key with a typo: z.strictObject refuses them, z.looseObject keeps them, for what another program
  // writes, which adds keys from one version to the next. The tests give types with `as` as they need.
  {
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", "src/**/*.contract.ts"],
    rules: {
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      "no-restricted-imports": ["error", {
        paths: ["zod", "zod/mini", "zod/v4", "zod/v4-mini"].map(name => ({ name, importNames: ["object"], message: ZOD_OBJECT }))
      }],
      "no-restricted-syntax": ["error", { selector: "CallExpression[callee.object.name=/^(z|zod)$/][callee.property.name='object']", message: ZOD_OBJECT }]
    }
  },
  // The frontend reads the variables of the environment through the container of the page, which gives only ENVIRONMENT and the variables
  // whose name starts with CAITS_PUBLIC_: the page sends them to every visitor. On the server, process.env would give it the secrets of
  // the backend. The block of the context maps, below, refuses process too.
  {
    files: ["src/frontend/**/*.ts"],
    rules: {
      "no-restricted-globals": ["error", {
        name: "process",
        message: "the frontend reads a variable in its di.ts, with container.env(\"CAITS_PUBLIC_…\") or container.optionalEnv(\"CAITS_PUBLIC_…\"): the page sends these variables to every visitor, and the others stay in the backend"
      }]
    }
  },
  // A context map translates an event into others: what the new events hold comes from the event that it reads (and, in the backend,
  // from its envelope), never from the clock, from chance, from the page or from a state that the map would keep. The modules of Node
  // that give the clock, chance and the process are refused as their globals are: node:crypto, node:timers, node:perf_hooks, node:process.
  {
    files: ["src/*/*/context-map.ts"],
    rules: {
      "no-restricted-globals": ["error", ...["window", "document", "globalThis", "self", "localStorage", "sessionStorage", "navigator", "location", "fetch", "crypto", "performance", "process", "setTimeout", "setInterval", "queueMicrotask"]
        .map(name => ({ name, message: "a context map reads only the event that it translates: the event of the context holds what the new events need" }))],
      "no-restricted-properties": ["error", ...[["Date", "now"], ["Math", "random"]]
        .map(([object, property]) => ({ object, property, message: "a context map reads only the event that it translates: the event of the context holds when and what" }))],
      "no-restricted-imports": ["error", {
        paths: ["crypto", "timers", "timers/promises", "perf_hooks", "process"].flatMap(name => [name, `node:${name}`])
          .map(name => ({ name, message: "a context map reads only the event that it translates: the event of the context holds when and what" }))
      }],
      "no-restricted-syntax": ["error",
        { selector: "NewExpression[callee.name='Date'][arguments.length=0], CallExpression[callee.name='Date']", message: "a context map reads only the event that it translates: the event of the context holds when" },
        { selector: "ImportExpression[source.value=/^(node:)?(crypto|timers|perf_hooks|process)(\\u002F|$)/]", message: "a context map reads only the event that it translates: the event of the context holds when and what" },
        { selector: "Program > VariableDeclaration[kind!='const'], Program > ExportNamedDeclaration > VariableDeclaration[kind!='const']", message: "a context map keeps no state: each line gives the new events from the event alone" },
        {
          selector: ["Program > VariableDeclaration", "Program > ExportNamedDeclaration > VariableDeclaration"]
            .map(declaration => `${declaration} > VariableDeclarator > NewExpression[callee.name=/^(Map|Set|WeakMap|WeakSet|Array)$/]`).join(", "),
          message: "a context map keeps no state: a Map, a Set or an Array that the file keeps would hold what the lines saw; each line gives the new events from the event alone"
        }
      ]
    }
  },
  // An end-to-end test starts from an empty app, on a server of its own: the `test` of Playwright alone has no server.
  {
    files: ["test/e2e/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        paths: [{ name: "@playwright/test", importNames: ["test", "expect"], message: "an end-to-end test imports test and expect from @ingenioz-it/caits/testing/e2e: each test gets a server of the app, which starts it empty" }]
      }]
    }
  },
  // A test that runs in the process (the domain, a use case, a controller, a view, an adapter in memory, a contract) waits for no time:
  // it waits for the promises, or moves a FakeScheduler. A wait of 10 ms proves only that nothing happened in 10 ms: on a loaded computer,
  // as during the mutation tests, the test passes when it should fail, or fails at random, and it is slow. The test of a real adapter meets
  // another program, the disk or the network: it waits for an event of it.
  { files: ["src/**/*.test.ts", "src/**/*.contract.ts"], rules: NO_TIME_RULES },
  {
    files: ["src/**/*.infra.test.ts"],
    ignores: ["src/**/in-memory-*.infra.test.ts"],
    rules: Object.fromEntries(Object.keys(NO_TIME_RULES).map(rule => [rule, "off"]))
  },
  {
    files: ["test/**/*.ts", "src/**/*.test.ts", "src/**/*.contract.ts"],
    rules: { "@typescript-eslint/unbound-method": "off", "@typescript-eslint/no-unsafe-assignment": "off", "@typescript-eslint/no-unsafe-member-access": "off", "@typescript-eslint/no-unsafe-argument": "off", "@typescript-eslint/no-unsafe-call": "off", "@typescript-eslint/require-await": "off", "@typescript-eslint/no-empty-function": "off" }
  }
);
