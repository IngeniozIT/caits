import { test as base } from "vitest";
import { createTestBackendApplication, type TestBackendApplication } from "./applications.js";

/**
 * Everything a test of the context map imports. `test` checks what the lines give: `contextMapScenario` the events of shared for an
 * event of the context, and the `ContextMap` the input DTOs for an event of shared (`inputsFor`) and the input DTOs for an event of the
 * context that it reacts to (`reactionsFor`).
 */
export { afterAll, afterEach, assert, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
export { ContextMap } from "../../messaging/ContextMap.js";
export { contextMapScenario } from "./contextMapScenario.js";
export type { TestBackendApplication } from "./applications.js";

/** A test of a flow, with `app`: it connects the contexts with the context map, and uses the Fakes of the environment of the tests. */
export const backendTest = base.extend<{ app: TestBackendApplication }>({
  app: async ({}, use) => { await use(createTestBackendApplication()); }
});
