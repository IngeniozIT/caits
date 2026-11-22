import type { Key } from "../../di/Container.js";
import { createFrontend } from "../../di/createFrontend.js";
import { discoveredFrontends } from "../../di/discoveredFrontends.js";
import type { Fetcher } from "../../di/Fetcher.js";
import { publicVariablesOf } from "../../di/variables.js";

const offline: Fetcher = input => Promise.reject(new Error(`A test frontend has no network: replace the dependency that asked for ${input}`));

/**
 * The frontend of a page, built from the di.ts of its contexts in the environment of the tests, but alone: no store and no context map
 * hears an event. A test sends input DTOs, as the stores do, and reads the events that the handlers published.
 */
export function createTestApplication() {
  const published: object[] = [];
  const alone = Object.fromEntries(Object.entries(discoveredFrontends.contexts).map(([name, context]) => [name, { ...context, store: undefined, map: [] }]));
  const page = createFrontend({ ...discoveredFrontends, contexts: alone }, { fetch: offline, variables: publicVariablesOf(process.env) });
  page.events.subscribe(event => { published.push(event); });

  return {
    /** Sends an input DTO to its handler. */
    send: (input: object): Promise<unknown> => page.bus.send(input),
    /** What a key stands for, built now if no handler needed it before: the Fake that the di.ts gives in the environment of the tests. */
    get: <T>(key: Key<T>): T => page.container.get(key),
    /**
     * Gives the dependency that the app uses in place of that of the di.ts: a test builds its own Fake, and keeps it to arrange and check
     * it. It comes at the start of the test: the container refuses to replace what the app used already.
     */
    use: <T, Given extends T>(key: Key<T>, value: Given): Given => page.container.replace(key, value),
    /** Every event the handlers published, in the order they published them. */
    published
  };
}

export type TestApplication = ReturnType<typeof createTestApplication>;
