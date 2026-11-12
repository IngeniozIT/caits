/**
 * Everything a presentation test of the frontend imports: the test of a view or of a component, `{name}.presentation.test.ts`. The file
 * starts with `// @vitest-environment happy-dom`. `mountView(View)` places the view with the real FrontendEventBus and Store of the
 * context of the test, and a Fake MessageBus that records the DTOs in `sent`; `testPresentation()` gives them alone, and `globalWith` the
 * $global that holds them.
 */
export { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
export { globalWith, mountView, testPresentation } from "./frontends.js";
export { mountTemplate, press, settle } from "./marko.js";
export { FakeScheduler } from "../shared/FakeScheduler.js";
export { flushPromises } from "../shared/time.js";
