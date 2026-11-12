import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules/**", "reports/**", ".stryker-tmp/**", "template/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    // The code turns off no rule: an exception lives here, for the files that need it.
    linterOptions: { noInlineConfig: true },
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "error",
      "no-empty-pattern": ["error", { allowObjectPatternsAsParameters: true }]
    }
  },
  {
    // TypeScript checks the names of the JavaScript files (checkJs), and knows the globals of Node.
    files: ["**/*.js", "**/*.mjs"],
    rules: { "no-undef": "off" }
  },
  {
    // The walk of the architecture check reads the nodes of two trees, of oxc and of Babel, which have no type (see Node in facts.mjs).
    files: ["quality/architecture/facts.mjs"],
    rules: { "@typescript-eslint/no-unsafe-member-access": "off", "@typescript-eslint/no-unsafe-assignment": "off", "@typescript-eslint/no-unsafe-argument": "off", "@typescript-eslint/no-unsafe-call": "off", "@typescript-eslint/no-unsafe-return": "off" }
  },
  {
    // The page of the tests removes the colors of the terminal from the names of the tests: a color starts with the character ESC.
    files: ["quality/test-docs/test-docs.mjs"],
    rules: { "no-control-regex": "off" }
  },
  {
    // The code of CAITS gives no type with `as`, as the code of a project: a value that comes from out of the kernel is checked before it
    // is read. The tests and the tools of the tests give types as they need.
    files: ["src/**/*.ts"],
    ignores: ["src/**/*.test.ts", "src/testing/**"],
    rules: { "@typescript-eslint/no-unsafe-type-assertion": "error" }
  },
  {
    // The erasure of types in the kernel, which TypeScript cannot check, and which comes from the kernel itself, never from out of the
    // app: the container gives back the instance of a key, which it keeps without its type; the plugin of the kernel writes on a class
    // its dependencies and its input DTO, which come back without a type, as the modules that it discovers; the registry of a $global
    // keeps the frontends by name; the message bus gives back what the handler of a DTO answers, which its controller reads as its output.
    files: [
      "src/di/Container.ts", "src/di/createBackend.ts", "src/di/createFrontend.ts", "src/di/discover.ts", "src/di/frontend.ts", "src/messaging/Controller.ts",
      "src/messaging/StreamController.ts", "src/messaging/SocketController.ts"
    ],
    rules: { "@typescript-eslint/no-unsafe-type-assertion": "off" }
  },
  {
    // Frontends starts empty: each context adds its frontend to it, by declaration merging.
    files: ["src/di/frontend.ts"],
    rules: { "@typescript-eslint/no-empty-object-type": "off" }
  },
  {
    // The kernel imports the virtual modules of its Vite plugin: the files that do name the types of these modules with a reference,
    // so that the program of a project, which only reaches the kernel through its imports, sees them too.
    files: ["src/**/*.ts"],
    rules: { "@typescript-eslint/triple-slash-reference": ["error", { path: "always" }] }
  },
  // A test that runs in the process waits for no time, as in a project (template/caits/eslint.js): it waits for the promises, or moves a
  // FakeScheduler. Three tests meet the time of the computer: the test of its scheduler, the one that shows that flushPromises leaves a
  // timer alone, and those of the server, which meet the network.
  {
    files: ["src/**/*.test.ts"],
    ignores: ["src/time/Scheduler.test.ts", "src/testing/shared/time.test.ts", "src/server/serve.test.ts"],
    rules: {
      "no-restricted-globals": ["error", "setTimeout", "setInterval", "setImmediate"],
      "no-restricted-properties": ["error", { object: "Date", property: "now" }, { object: "performance", property: "now" }],
      "no-restricted-imports": ["error", "node:timers", "node:timers/promises"],
      "no-restricted-syntax": ["error", "NewExpression[callee.name='Date'][arguments.length=0]", "CallExpression[callee.name='Date']"]
    }
  },
  {
    files: ["bin/**/*.test.ts", "src/**/*.test.ts", "src/testing/**/*.ts", "test/**/*.ts"],
    rules: { "@typescript-eslint/unbound-method": "off", "@typescript-eslint/no-unsafe-assignment": "off", "@typescript-eslint/no-unsafe-member-access": "off", "@typescript-eslint/no-unsafe-argument": "off", "@typescript-eslint/no-unsafe-call": "off", "@typescript-eslint/require-await": "off", "@typescript-eslint/no-empty-function": "off" }
  }
);
