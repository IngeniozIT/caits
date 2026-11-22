import { globSync } from "node:fs";

/**
 * The code that Stryker changes, without its tests, contracts and test bindings, nor the bindings of the app (di.ts, di.<environment>.ts):
 * the end-to-end tests run the bindings, and Stryker runs no end-to-end test. Stryker warns of a pattern that matches no file, as in a
 * project without code yet, or without a frontend context: only the patterns that match files.
 */
const MUTATE = ["src/**/*.ts", "!src/**/*.test.ts", "!src/**/*.contract.ts", "!src/**/test.di.ts", "!src/*/*/di.ts", "!src/backend/*/di.*.ts"]
  .filter(pattern => globSync(pattern.replace(/^!/, "")).length > 0);

/**
 * The mutation tests. Stryker runs the tests in Vitest, which stays started from one mutant to the next: for each mutant, the tests
 * that run its code. A counter stops the code of a mutant that loops without end.
 */
export default {
  testRunner: "vitest",
  // The tests find the code through the discovery of CAITS too, not only through their imports: the first run runs them all, and tells
  // which test runs which code. The pool of Vitest by default: a fork of Node for the tests.
  vitest: { configFile: "quality/vite.config.ts", related: false, pool: "forks" },
  // A new project has no test yet. As soon as there is code, its mutants have no coverage, and fail the check.
  allowEmpty: true,
  checkers: ["typescript"],
  tsconfigFile: "quality/caits/tsconfig.mutation.json",
  mutate: MUTATE,
  reporters: ["progress", "json", "html"],
  htmlReporter: { fileName: "reports/mutation/index.html" },
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  tempDirName: "tmp/tests/stryker-sandboxes",
  cleanTempDir: true,
  thresholds: { high: 100, low: 100, break: 100 },
  // Half of the cores of the processor: on more, each process slows the others, and the tests of a mutant run past their time.
  // MUTATION_CONCURRENCY, in the environment or the file of variables of `caits mutation` (--env, else .env), gives another number.
  concurrency: "50%",
  // The clock stops a mutant whose tests run three times as long as without it, and 15 s more: a mutant that survives, which runs the
  // most tests, stays under it on a loaded machine. The counter of Stryker stops most of the mutants that loop without end before.
  timeoutMS: 15000,
  timeoutFactor: 3,
  // Stryker keeps the results of a run, and tests again only the mutants whose code or tests changed. `caits mutation` runs them all
  // when the dependencies or the configuration change; --force runs them all too.
  incremental: true,
  incrementalFile: "reports/mutation/incremental.json",
  // A static mutant changes code that runs as a module loads, as a constant: all the tests that load it run it, and Stryker warns that
  // they take time. CAITS tests them all, and counts as killed one whose code throws as soon as a test loads it (`caits mutation`).
  warnings: { slow: false },
  // The builds, the data of the app and the output of the tests (tmp/) stay out of the sandbox: under `caits check`, the end-to-end tests
  // empty dist/ and tmp/tests/playwright-results/ while Stryker copies the project.
  ignorePatterns: ["reports", "tmp", "playwright-report", "dist", ".marko-run"]
};
