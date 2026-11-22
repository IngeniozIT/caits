import { test as base } from "vitest";
import { createTestApplication, type TestApplication } from "./applications.js";

/** Everything an application test of the backend imports: the test of a use case, written as a scenario. */
export { afterAll, afterEach, assert, beforeAll, beforeEach, describe, expect, vi } from "vitest";
export { applicationScenario } from "./applicationScenario.js";
export { FakeScheduler } from "../shared/FakeScheduler.js";
export { flushPromises } from "../shared/time.js";
export type { TestApplication } from "./applications.js";

/** A test with `app`: every context, each one alone, built from its di.ts in the environment of the tests. */
export const test = base.extend<{ app: TestApplication }>({
  app: async ({}, use) => { await use(createTestApplication()); }
});
