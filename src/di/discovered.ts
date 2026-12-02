/// <reference path="../virtual-modules.d.ts" />
import { definitions, handlers, controllers, maps, errorResponses } from "virtual:kernel/backend";
import { discover } from "./discover.js";

/**
 * Every context of the backend: its di.ts, its use cases, its controllers, its context map and its error responses. The plugin of the
 * kernel finds them.
 */
export const discovered = discover({ definitions, handlers, controllers, maps, errorResponses });
