/** The types of e2e.js, for the projects: TypeScript reads no types from the JavaScript of a package. Keep them the same as e2e.js. */
import type { PlaywrightTestArgs, PlaywrightTestOptions, PlaywrightWorkerArgs, PlaywrightWorkerOptions, TestType } from "@playwright/test";

export { expect } from "@playwright/test";

/** The options of the end-to-end tests that a project gives in its Playwright configuration, in `use`. */
export type EndToEndOptions = {
  /**
   * The variables of the environment of the servers of the app, besides those of the tests: the fakes of the programs that the app runs,
   * as `use: { ...caits.use, serverEnv: { FAKE_COMMAND: "…" } }` in quality/playwright.config.ts.
   */
  serverEnv: Readonly<Record<string, string>>;
};

/** What each end-to-end test gets, besides what Playwright gives. */
export type EndToEndTestFixtures = {
  /** The files of the data folder of the test, by their paths in it, before its backend boots: `test.use({ files: { "notes.json": "[]" } })`. */
  files: Readonly<Record<string, string>>;
  /** The data folder of the test, in tmp: what the backend of the test keeps, and where the test may write as it runs. */
  dataDirectory: string;
};

/**
 * The `test` of the end-to-end tests: each worker of Playwright starts a server of the app of its own, and before each test, its backend
 * boots again, empty, on a new data folder in tmp, with the files of the test.
 */
export declare const test: TestType<PlaywrightTestArgs & PlaywrightTestOptions & EndToEndTestFixtures, PlaywrightWorkerArgs & PlaywrightWorkerOptions & EndToEndOptions>;
