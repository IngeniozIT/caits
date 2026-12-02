/** The modules of the kernel's Vite plugin (vite.js): the files of the contexts, by their path from the root of the project. */
declare module "virtual:kernel/backend" {
  import type { Translation } from "@ingenioz-it/caits/messaging/ContextMap";
  type Modules = Record<string, Record<string, unknown>>;
  export const definitions: Record<string, unknown>;
  export const handlers: Modules;
  export const controllers: Modules;
  export const maps: Record<string, Translation[]>;
  export const errorResponses: Record<string, unknown>;
}

declare module "virtual:kernel/frontend" {
  import type { Line } from "@ingenioz-it/caits/messaging/FrontendContextMap";
  type Modules = Record<string, Record<string, unknown>>;
  export const definitions: Record<string, unknown>;
  export const handlers: Modules;
  export const stores: Record<string, unknown>;
  export const maps: Record<string, readonly Line[]>;
}

declare module "virtual:marko-run/__marko-run__router.js";
