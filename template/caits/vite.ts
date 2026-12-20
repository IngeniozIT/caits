import { fileURLToPath } from "node:url";
import marko from "@marko/run/vite";
import { defineConfig } from "vitest/config";
import { adapter, kernel, STYLE_FOLDER, testProjects, testVariables, wholeRouteTypes } from "@ingenioz-it/caits/vite";

/**
 * The folder of the stylesheets of the app. Sass looks in it after the folder of a stylesheet: each stylesheet of the routes loads the
 * partials of style/ by their name (`@use "values"`), from any folder. The architecture check reads the same load path: a context
 * does not load the stylesheets of the routes.
 */
const STYLE_LOAD_PATH = fileURLToPath(new URL(`../../${STYLE_FOLDER}`, import.meta.url));

/**
 * The build folder. `caits check` runs the checks at once: it gives each one a build folder of its own (CAITS_OUT_DIR), else they empty
 * the folder of each other. So do the processes of the mutation tests, which Stryker numbers (STRYKER_MUTATOR_WORKER): the Marko plugin
 * empties the entries of the routes in the build folder, then writes them again, as a test loads a route. Without either, the build goes
 * in dist/, which `npm start` runs.
 */
const worker = process.env.STRYKER_MUTATOR_WORKER;
const OUT_DIR = worker === undefined ? process.env.CAITS_OUT_DIR || "dist" : `node_modules/.caits/mutation/${worker}`;

export default defineConfig({
  // The adapter of CAITS: the server of `npm start` and that of `caits dev` boot the backend, start its start controllers and its timers,
  // and stop it on SIGTERM.
  plugins: [wholeRouteTypes(), marko({ adapter: adapter() }), kernel()],
  // The build keeps the names of the classes: the errors of CAITS name them, and the build would else number a class that has the name
  // of another, as a DTO of the backend and one of the frontend (`No handler takes AddMessageCommand$1`).
  build: { outDir: OUT_DIR, rolldownOptions: { output: { keepNames: true } } },
  css: { preprocessorOptions: { scss: { loadPaths: [STYLE_LOAD_PATH] } } },
  test: {
    // One project of Vitest per kind of test, which the name of each test says, as back:domain or front:presentation: each npm script
    // test:<kind> runs one (`npm run test:back:infra`), and test:back and test:front those of a side.
    projects: testProjects(),
    // The variables of .infra/test.env: its ENVIRONMENT is the environment of the backend of each test. A variable of the terminal wins.
    env: testVariables(),
    // A new project has no test yet. The coverage asks for the tests of the code as soon as there is code.
    passWithNoTests: true,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // The di.ts of each context too: the end-to-end tests run the entries of their environment, out of Vitest.
      exclude: ["src/**/*.test.ts", "src/**/*.contract.ts", "src/*/*/di.ts"],
      reporter: ["text-summary", "text", "html"],
      reportsDirectory: "reports/coverage",
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 }
    }
  }
});
