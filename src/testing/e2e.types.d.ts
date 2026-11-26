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

/** What each end-to-end test gets, besides the fixtures of Playwright. */
export type EndToEndTestArgs = {
  /**
   * The variables of the backend of the test, over those of the server: `container.env(name)` and `container.optionalEnv(name)` read them
   * during this boot. Empty by default. A project gives them the resources of the test, which fixtures of its own make and release:
   * `backendEnv: async ({ dataDirectory }, use) => { await use({ DATA_DIRECTORY: dataDirectory }); }` in a `test.extend`.
   */
  backendEnv: Readonly<Record<string, string>>;
  /**
   * Runs the work before the backend of the test boots, at its first request: the data that the test writes, as files or rows of a
   * database. A request that comes meanwhile waits for the work, which sends none itself. It throws, and runs nothing, once the first
   * request of the test came.
   */
  beforeBoot: (work: () => Promise<void>) => Promise<void>;
};

/**
 * The `test` of the end-to-end tests: each worker of Playwright starts a server of the app of its own, and the backend of each test boots
 * at its first request, with the variables of `backendEnv`.
 */
export declare const test: TestType<PlaywrightTestArgs & PlaywrightTestOptions & EndToEndTestArgs, PlaywrightWorkerArgs & PlaywrightWorkerOptions & EndToEndOptions>;
