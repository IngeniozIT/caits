import { test as base } from "vitest";
import { createTestApplication, type TestApplication } from "./applications.js";

/** Everything an application test of the frontend imports: the test of a use case, written as a scenario. */
export { afterAll, afterEach, beforeAll, beforeEach, describe, expect, vi } from "vitest";
export { applicationScenario } from "./applicationScenario.js";
export { FakeScheduler } from "../shared/FakeScheduler.js";
export { flushPromises } from "../shared/time.js";
export type { TestApplication } from "./applications.js";

/** A test with `app`: the frontend of a page, built from the di.ts of its contexts in the environment of the tests, without its stores and its context maps. */
export const test = base.extend<{ app: TestApplication }>({
  app: async ({}, use) => { await use(createTestApplication()); }
});
