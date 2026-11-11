import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import type { EndToEndOptions } from "@ingenioz-it/caits/testing/e2e";

/** This file is in quality/caits/: the root of the project is two folders up. */
const root = join(import.meta.dirname, "../..");
const fileOf = (specifier: string) => fileURLToPath(import.meta.resolve(specifier));

/**
 * The end-to-end tests run on the production build, which `caits e2e` builds first. A test imports `test` and `expect` from
 * @ingenioz-it/caits/testing/e2e: each worker of Playwright starts a server of the app of its own, on a free port, and its backend boots
 * again, empty, before each test, on a new data folder in tmp with the files of the test. Each test thus starts from an empty app, and the
 * tests run at once, with as many workers as Playwright takes by default: half of the cores. `serverEnv` gives the servers the variables
 * of their environment, as the fakes of the programs that the app runs.
 */
export default defineConfig<object, EndToEndOptions>({
  testDir: join(root, "test/e2e"),
  outputDir: join(root, "test-results"),
  fullyParallel: true,
  reporter: [["list"], [fileOf("@ingenioz-it/caits/quality/test-docs/playwright-reporter")]],
  use: { serverEnv: {} }
});
