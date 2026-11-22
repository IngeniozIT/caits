import { createFrontend, type Page } from "./createFrontend.js";
import { discoveredFrontends } from "./discoveredFrontends.js";
import type { Fetcher } from "./Fetcher.js";
import { PAGE_VARIABLES } from "./variables.js";

/**
 * The frontends of the contexts, by name. Each context adds its own, next to its type:
 * `declare module "@ingenioz-it/caits/di/frontend" { interface Frontends { counter: CounterFrontend } }`.
 */
export interface Frontends {}

const kept = Symbol("frontends");
const built = Symbol("page");
type Global = { fetch?: Fetcher; [PAGE_VARIABLES]?: Record<string, string>; [kept]?: Map<string, unknown>; [built]?: Page };

/** The frontends kept on a $global, by name. A test can put its own there before a view asks. */
export function frontendsOn($global: object): Map<string, unknown> {
  return ($global as Global)[kept] ??= new Map<string, unknown>();
}

/**
 * The frontend of a context, for the views of one $global: the server has one $global per request, the browser one per page. The
 * frontend of the page is built the first time a view asks, from the variables that the page holds: one container and one event bus for
 * every context. On the server, it reaches the API with the fetch of the request (Marko Run, in the same process); in the browser, with
 * the fetch of the browser.
 */
export function frontendOf<Name extends keyof Frontends>($global: object, name: Name): Frontends[Name] {
  const frontends = frontendsOn($global);
  if (!frontends.has(name)) frontends.set(name, pageOf($global).frontendOf(name));
  return frontends.get(name) as Frontends[Name];
}

function pageOf($global: Global): Page {
  return $global[built] ??= createFrontend(discoveredFrontends, {
    fetch: $global.fetch ?? ((input, init) => fetch(input, init)),
    variables: $global[PAGE_VARIABLES] ?? {}
  });
}
