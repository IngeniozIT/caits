// JavaScript, not TypeScript: Node loads this file itself when Vite loads its configuration, and Node strips no types in node_modules,
// where a project installs the kernel. TypeScript checks the types of the comments; vite.types.d.ts gives them to the projects.
import { promises as files } from "node:fs";
import MagicString from "magic-string";
import { normalizePath, parseSync } from "vite";
import { declareDependencies } from "./di/declareDependencies.js";
import { fileVariables } from "./server/ports.js";

export { STYLE_FOLDER } from "../quality/architecture/adapters/scss.mjs";
export { adapter } from "./adapter.js";
export { testProjects } from "./testKinds.js";

/** @import { Plugin } from "vite" */
/** @import { KernelOptions } from "./vite.types.js" */

/**
 * The variables of the tests, for `test.env` of the configuration of Vitest: those of the file of variables of the tests,
 * .infra/test.env, that the environment does not set itself. Its ENVIRONMENT is the environment of the backend of each test, and a
 * variable of the terminal wins over the file (`ENVIRONMENT=dev npm test`).
 * @returns {Record<string, string | undefined>}
 */
export const testVariables = () => fileVariables(".infra/test.env");

/** The name of this package: the app imports the tokens of the kernel (EventPublisher, Fetcher, MessageBus…) with it. */
const KERNEL = "@ingenioz-it/caits";

/** The folder of the kernel: its classes and its tokens need the same code (a Controller gets its MessageBus, a token its name). */
const OWN_FOLDER = `${normalizePath(import.meta.dirname)}/`;

/**
 * The plugins of the kernel, for Vite and Vitest:
 * - the dependencies of the classes, for the containers (see declareDependencies);
 * - the contexts, found by convention in {source}/backend and {source}/frontend (see discovered.ts and discoveredFrontends.ts);
 * - the variables that each page sends to the browser (see pageVariables);
 * - the files that @marko/run generates, without a source map (see generatedFiles);
 * - the source maps of the stylesheets during development, without the option that Vite deprecates (see stylesheetSourceMaps);
 * - the files that the development server does not watch (see unwatched).
 * @param {KernelOptions} [options]
 * @returns {Plugin[]}
 */
export function kernel({ source = "src" } = {}) {
  const folder = `/${source.replace(/^\/+|\/+$/g, "")}`;
  return [dependencies(folder), contexts(folder), pageVariables(), generatedFiles(), stylesheetSourceMaps(), unwatched()];
}

/** The router that @marko/run generates, and the import of the function that builds the context of each request. */
const ROUTER = /[/\\]__marko-run__router\.js$/;
const CREATE_CONTEXT = /import \{([^}]*)\bcreateContext\b([^}]*)\} from ("[^"]*\/runtime\/internal");/;

/**
 * Gives each page the variables of the process that the frontend reads (ENVIRONMENT, and those whose name starts with CAITS_PUBLIC_):
 * the router of @marko/run builds the context of each request, the $global of its page, with its createContext; the plugin gives the
 * router that of di/variables.ts, whose context holds the variables, and makes Marko send them to the browser with the page.
 * @returns {Plugin}
 */
function pageVariables() {
  return {
    name: "kernel-page-variables",
    transform(code, id) {
      if (!ROUTER.test(id)) return undefined;
      const imported = CREATE_CONTEXT.exec(code);
      if (!imported) throw new Error(`${id} imports no createContext from the runtime of @marko/run: the kernel cannot give the variables of the environment to the pages`);
      const [statement, before, after, from] = imported;
      const module = new MagicString(code);
      module.overwrite(imported.index, imported.index + statement.length, [
        `import {${before}createContext as createContextOfMarkoRun${after}} from ${from};`,
        `import { withPageVariables } from ${JSON.stringify(`${OWN_FOLDER}di/variables.ts`)};`,
        "const createContext = withPageVariables(createContextOfMarkoRun);"
      ].join("\n"));
      return { code: module.toString(), map: module.generateMap({ hires: true, source: id }) };
    }
  };
}

/**
 * The checks write their reports while the development server runs: a report is not a file of the app, and reloads no page. The tests
 * write their output in tmp/tests/, out of the folder of Playwright that Vite ignores by default (test-results/). The sandbox of the
 * mutation tests (tmp/tests/stryker-sandboxes/) copies the project, its tsconfig.json too: the server would empty its cache at each copy,
 * and lose the dependencies that it optimized. A plugin says it, not the configuration of Vite: `caits dev` gives the port of HMR in
 * `server.hmr`, which Vite merges with a warning into a `server` of the configuration.
 * @returns {Plugin}
 */
function unwatched() {
  return {
    name: "kernel-watch",
    config: () => ({ server: { watch: { ignored: ["**/reports/**", "**/tmp/tests/**"] } } })
  };
}

/** A file that @marko/run generates, as its router: it has a path in the project, but stays in memory. */
const GENERATED = /[/\\]__marko-run__[^?/\\]+\.js$/;

/**
 * Removes the source map of the files that @marko/run generates, after the transforms of the other plugins. Vitest replaces
 * import.meta.env in them, with a map to the file that does not give its text: Vite looks for the file on the disk, and warns that the
 * map points to missing source files. The code of these files is generated: no source shows more than the code.
 * @returns {Plugin}
 */
function generatedFiles() {
  return {
    name: "kernel-generated-files",
    enforce: "post",
    transform: (code, id) => GENERATED.test(id) ? { code, map: { mappings: "" } } : undefined
  };
}

/**
 * Turns on the source maps of the stylesheets during development with `dev.sourcemap.css`. @marko/run turns them on with
 * `css.devSourcemap`, which Vite deprecates, and warns of at each start. The choice of the project in `dev.sourcemap` wins, as in Vite.
 * The plugin removes the deprecated option from the configuration itself: a configuration that a plugin gives can add a key, not remove
 * one.
 * @returns {Plugin}
 */
function stylesheetSourceMaps() {
  return {
    name: "kernel-stylesheet-source-maps",
    enforce: "post",
    config({ css, dev }) {
      if (css?.devSourcemap === undefined) return undefined;
      const sourceMaps = css.devSourcemap;
      delete css.devSourcemap;
      const chosen = typeof dev?.sourcemap === "boolean" || dev?.sourcemap?.css !== undefined;
      return chosen ? undefined : { dev: { sourcemap: { css: sourceMaps } } };
    }
  };
}

/**
 * Writes, after the code of each module, the dependencies of its classes and the names of its tokens: in the modules whose classes the
 * containers build, those of the project and those of the kernel. They are written before the minifier renames the code.
 * @param {string} source
 * @returns {Plugin}
 */
function dependencies(source) {
  /** @type {string[]} */
  let folders = [];
  return {
    name: "kernel-dependencies",
    enforce: "pre",
    configResolved: config => { folders = [`${config.root}${source}/`, OWN_FOLDER]; },
    transform(code, id) {
      if (!id.endsWith(".ts") || !folders.some(folder => id.startsWith(folder))) return undefined;
      const declarations = declareDependencies(code, id, parseSync, [KERNEL]);
      if (declarations === undefined) return undefined;
      // The written code maps to no line of the module: the stack traces and the coverage show only the code of the module.
      const module = new MagicString(code).append(`\n${declarations}`);
      return { code: module.toString(), map: module.generateMap({ hires: true, source: id }) };
    }
  };
}

/**
 * The modules that find the contexts: each export of a module is a pattern of files, from the source folder, and whether it takes only
 * the default export of each file.
 * @type {Record<string, [name: string, pattern: string, onlyDefault?: boolean][]>}
 */
const CONTEXT_MODULES = {
  "virtual:kernel/backend": [
    ["definitions", "backend/*/di.ts", true],
    ["handlers", "backend/*/{command,query}/*/*.handler.ts"],
    ["controllers", "backend/*/{command,query}/*/*.controller.ts"],
    ["maps", "backend/*/context-map.ts", true],
    ["errorResponses", "backend/*/presentation/error-responses.ts", true]
  ],
  "virtual:kernel/frontend": [
    ["definitions", "frontend/*/di.ts", true],
    ["handlers", "frontend/*/{command,query}/*/*.handler.ts"],
    ["stores", "frontend/*/presentation/store/*Store.ts", true],
    ["maps", "frontend/*/context-map.ts", true]
  ]
};

/**
 * The modules that find the contexts. Vite reads the patterns when it builds: they must be literal, and they start at the root of the
 * project, because a virtual module has no folder.
 * Vite and Vitest follow the files that a module loaded, but not the new files that its patterns find: when a file of a pattern comes
 * or goes, the plugin makes the environments load the module again. It also tells the watcher that the files that import the module
 * changed: Vitest, in watch mode, then runs again the tests that use them (a new handler is found without a restart of Vitest).
 * @param {string} source
 * @returns {Plugin}
 */
function contexts(source) {
  /** @type {(pattern: string, onlyDefault?: boolean) => string} */
  const glob = (pattern, onlyDefault = false) =>
    `import.meta.glob(${JSON.stringify(`${source}/${pattern}`)}, { eager: true${onlyDefault ? `, import: "default"` : ""} })`;
  /** A pattern as a regular expression: `*` is a part of a name, without "/", and `{command,query}` one of these names. */
  const matcherOf = (/** @type {string} */ pattern) => new RegExp(`^${`${source}/${pattern}`.replace(/[.+?^$()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*")
    .replace(/\{([^}]*)\}/g, (/** @type {string} */ _, /** @type {string} */ names) => `(?:${names.split(",").join("|")})`)}$`);
  const modules = Object.entries(CONTEXT_MODULES).map(([id, exports]) => ({
    id,
    code: exports.map(([name, pattern, onlyDefault]) => `export const ${name} = ${glob(pattern, onlyDefault)};`).join("\n"),
    matchers: exports.map(([, pattern]) => matcherOf(pattern))
  }));
  const moduleOf = (/** @type {string} */ id) => modules.find(module => module.id === id);
  let root = "";
  return {
    name: "kernel-contexts",
    config: () => ({
      // Vite processes the package as the code of the project, also when it is installed: it holds TypeScript and imports these modules.
      ssr: { noExternal: [KERNEL] },
      optimizeDeps: { exclude: [KERNEL] },
      // The shortcut #shared leads to the backend context shared from every file, and #frontend-shared to the frontend context shared
      // (the tsconfig.json of the project says it to TypeScript). Vite reads an alias before the "imports" of the package.json of a
      // context (#context), which cannot lead out of the context.
      resolve: {
        alias: [
          { find: /^#shared\//, replacement: `${source}/backend/shared/` },
          { find: /^#frontend-shared\//, replacement: `${source}/frontend/shared/` }
        ]
      }
    }),
    configResolved: config => { root = config.root; },
    configureServer: server => {
      /** @param {string} file */
      const reload = file => {
        const path = normalizePath(file);
        if (!path.startsWith(`${root}/`)) return;
        const fromRoot = path.slice(root.length);
        for (const { id } of modules.filter(({ matchers }) => matchers.some(matcher => matcher.test(fromRoot)))) {
          /** @type {Set<string>} */
          const importers = new Set();
          for (const { moduleGraph } of Object.values(server.environments)) {
            const loaded = moduleGraph.getModuleById(`\0${id}`);
            if (!loaded) continue;
            moduleGraph.invalidateModule(loaded);
            for (const { file: importer } of loaded.importers) if (importer) importers.add(importer);
          }
          for (const importer of importers) server.watcher.emit("change", importer);
        }
      };
      server.watcher.on("add", reload);
      server.watcher.on("unlink", reload);
    },
    resolveId: id => moduleOf(id) ? `\0${id}` : undefined,
    load: id => id.startsWith("\0") ? moduleOf(id.slice(1))?.code : undefined
  };
}

/** The file of the types of the routes, which @marko/run writes in the folder .marko-run of the project. */
const ROUTE_TYPES = /[\\/]\.marko-run[\\/]routes\.d\.ts$/;
let routeTypesWrittenWhole = false;
let drafts = 0;

/**
 * Makes @marko/run write the types of the routes (.marko-run/routes.d.ts) whole. It writes the file in place each time it reads the
 * routes (a build, a start of Vitest or of the development server): while it writes, the file is empty. `caits check` runs the checks
 * at once, and the lint and the type check read this file: they saw it empty when another check started. Now the text goes in a file of
 * its own, which then takes the name of the file. @marko/run gives no other way: the plugin replaces the writeFile of node:fs, for this
 * file only, as soon as the configuration of Vite makes the plugin, before the plugins write anything.
 * @returns {Plugin}
 */
export function wholeRouteTypes() {
  if (!routeTypesWrittenWhole) {
    routeTypesWrittenWhole = true;
    const { writeFile, rename } = files;
    /** @type {typeof files.writeFile} */
    const writeWhole = async (file, data, options) => {
      if (typeof file !== "string" || !ROUTE_TYPES.test(file)) return writeFile(file, data, options);
      const draft = `${file}.${process.pid}.${++drafts}.tmp`;
      await writeFile(draft, data, options);
      await rename(draft, file);
    };
    files.writeFile = writeWhole;
  }
  return { name: "caits-whole-route-types" };
}
