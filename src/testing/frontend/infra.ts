/** Everything an infra test of the frontend imports: the contract of a port, the test of each implementation that runs it, and the scenario of an adapter that calls an API. */
export { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
export { FakeScheduler } from "../shared/FakeScheduler.js";
export { flushPromises } from "../shared/time.js";
export { httpScenario } from "./httpScenario.js";
