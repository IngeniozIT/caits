import type { Fetcher } from "../../di/Fetcher.js";
import { frontendOf, type Frontends } from "../../di/frontend.js";

/** Everything an integration test of the frontend imports: the flows of a context again, with the real infra implementations. */
export { afterAll, afterEach, assert, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
export { FakeScheduler } from "../shared/FakeScheduler.js";
export { flushPromises } from "../shared/time.js";

/** The whole frontend of a page: the frontend of each context, as a view gets it. */
export type ProductionFrontend = { of<Name extends keyof Frontends>(name: Name): Frontends[Name] };

/**
 * The whole frontend, as the views of one page get it, built from the di.ts of the contexts only: the real infra implementations, as
 * in production, and the context maps, which carry the events of shared from a context to the others. It reaches the API with this
 * fetch, which answers as the backend would. `of(name)` gives the frontend of a context, as `frontendOf($global, name)` gives it to a
 * view: built the first time, then the same one.
 */
export function productionFrontend(fetch: Fetcher): ProductionFrontend {
  const $global = { fetch };
  return { of: name => frontendOf($global, name) };
}
