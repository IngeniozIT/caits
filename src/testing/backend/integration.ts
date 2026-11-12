import { createBackend } from "../../di/createBackend.js";
import { discovered } from "../../di/discovered.js";

/** Everything an integration test imports: flows of the context map again, with the real infra implementations. */
export { afterAll, afterEach, assert, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
export { FakeScheduler } from "../shared/FakeScheduler.js";
export { flushPromises } from "../shared/time.js";

/** The whole backend, built from the di.ts of the contexts only: the real infra implementations, as in production. */
export const productionBackend = () => createBackend(discovered);
