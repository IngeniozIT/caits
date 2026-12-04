import type { Adapter } from "@marko/run/vite";
import type { Plugin } from "vite";

/** The types of vite.js, for the projects: TypeScript reads no types from the JavaScript of a package. Keep them the same as vite.js. */

export type KernelOptions = {
  /** The folder that holds backend/ and frontend/, from the root of the project. */
  source?: string;
};

/** The plugins of the kernel, for Vite and Vitest: the dependencies of the classes, and the contexts of the project. */
export declare function kernel(options?: KernelOptions): Plugin[];

/**
 * The variables of the tests, for `test.env` of the configuration of Vitest: those of .infra/test.env that the environment does not set
 * itself.
 */
export declare function testVariables(): Record<string, string | undefined>;

/** The folder of the stylesheets of the app, from its root: the load path of Sass, which the architecture check reads too. */
export declare const STYLE_FOLDER: string;

/** Makes @marko/run write the types of the routes whole: `caits check` runs the checks at once, and some of them read these types. */
export declare function wholeRouteTypes(): Plugin;

/**
 * The adapter of @marko/run for a CAITS app: the server of `npm start` (the entry that it gives to `npm run build`) and that of `caits dev`
 * boot the backend, start its timers, and stop it on SIGTERM or SIGINT; `caits dev` boots it again when its code changes.
 */
export declare function adapter(): Adapter;

/**
 * The projects of Vitest of a project, one per kind of test, which the name of each test says: `back:domain`, `back:application`,
 * `back:presentation`, `back:infra`, `back:context-map`, the same for the frontend, and `quality`. Each takes the configuration of the project, and runs the tests of its kind: `vitest run --project back:infra`,
 * `--project 'front:*'`.
 */
export declare function testProjects(): { extends: true; test: { name: string; include: string[] } }[];
