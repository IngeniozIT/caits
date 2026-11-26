import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import type { EndToEndOptions } from "@ingenioz-it/caits/testing/e2e";

/** This file is in quality/caits/: the root of the project is two folders up. */
const root = join(import.meta.dirname, "../..");
const fileOf = (specifier: string) => fileURLToPath(import.meta.resolve(specifier));

/**
 * The end-to-end tests run on the production build, which `caits e2e` builds first. A test imports `test` and `expect` from
 * @ingenioz-it/caits/testing/e2e: each worker of Playwright starts a server of the app of its own, on a free port, in the environment
 * ENVIRONMENT of `caits e2e` (its --env file). The backend of each test boots at the first request of the test, with the variables of
 * `backendEnv`: a fixture of the project that gives each test new resources, as a new data folder, starts each test from an empty app.
 * The tests run at once, with as many workers as Playwright takes by default: half of the cores. `serverEnv` gives the servers the
 * variables of their environment, as the fakes of the programs that the app runs.
 */
export default defineConfig<object, EndToEndOptions>({
  testDir: join(root, "test/e2e"),
  outputDir: join(root, "tmp/tests/playwright-results"),
  fullyParallel: true,
  reporter: [["list"], [fileOf("@ingenioz-it/caits/quality/test-docs/playwright-reporter")]],
  use: { serverEnv: {} }
});
