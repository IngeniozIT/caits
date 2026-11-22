/// <reference path="../virtual-modules.d.ts" />
import { bindings, environments, handlers, controllers, maps } from "virtual:kernel/backend";
import { discover } from "./discover.js";

/**
 * Every context of the backend in an environment: its di.ts, with the di.<environment>.ts of the environment over it, its use cases, its
 * controllers and its context map. The plugin of the kernel finds them.
 */
export const discoveredIn = (environment: string | undefined) => discover({ bindings, environments, handlers, controllers, maps }, environment);

/** Every context of the backend, with its di.ts only. */
export const discovered = discoveredIn(undefined);
