/// <reference path="../virtual-modules.d.ts" />
import { definitions, handlers, maps, stores } from "virtual:kernel/frontend";
import { discoverFrontends } from "./discoverFrontends.js";

/** The frontend: the di.ts of each context, its use cases, its store and its context map. The plugin of the kernel finds them. */
export const discoveredFrontends = discoverFrontends({ definitions, handlers, stores, maps });
