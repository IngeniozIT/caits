// The adapter of @marko/run for a CAITS app: quality/caits/vite.ts gives it to the plugin of @marko/run. JavaScript, not TypeScript: Node
// loads it with the configuration of Vite, and strips no types in node_modules, where a project installs the kernel.
// - `npm run build` builds the server of `npm start` from server/entry.ts: it boots the backend, and stops it on SIGTERM, on SIGINT, or on
//   an error that nothing handled.
// - `caits dev` serves the app with the dev server of @marko/run, in a server of its own (server/serve.js): it boots the backend through
//   Vite, and stops it when it closes. It gives the requests that ask for a WebSocket to the router of the app, as the dev server of
//   @marko/run gives it the others.
import { fileURLToPath } from "node:url";
import baseAdapter, { createDevServer } from "@marko/run/adapter";
import { PORTS } from "./server/ports.js";
import { serve } from "./server/serve.js";

/** @import { Adapter } from "@marko/run/vite" */
/** @import { ModuleNode, ViteDevServer } from "vite" */

const ENTRY = fileURLToPath(new URL("./server/entry.ts", import.meta.url));
const KERNEL = fileURLToPath(new URL("./server/kernel.ts", import.meta.url));

/**
 * The adapter of @marko/run that serves a CAITS app: that of Node, whose server boots the backend and stops it.
 * @returns {Adapter}
 */
export function adapter() {
  return {
    ...baseAdapter(),
    name: "caits",
    getEntryFile: () => ENTRY,
    startDev: async ({ config, options }) => {
      const vite = await createDevServer(config);
      /** @type {Awaited<ReturnType<typeof serve>>} */
      let served;
      try {
        served = await serve({
          handle: vite.middlewares,
          route: async (request, incoming) => {
            await vite.ssrLoadModule("@marko/run/router");
            return globalThis.__marko_run__.fetch(request, { request: incoming });
          },
          port: options.port ?? PORTS.PORT,
          boot: async () => /** @type {typeof import("./server/kernel.js")} */ (await vite.ssrLoadModule(KERNEL)).boot()
        });
      } catch (error) {
        // A first boot that fails, or a port in use: the server of Vite and its watcher would keep the command alive, and nothing would
        // answer. The command ends, with the error.
        await vite.close();
        throw error;
      }
      // The words of the server of @marko/run: who waits for the server reads them.
      console.log(`\n  Server listening at\n  http://localhost:${served.port}\n`);
      return {
        port: served.port,
        close: async () => {
          await served.close();
          await vite.close();
        }
      };
    }
  };
}

/**
 * Whether the backend that Vite loaded imports a file, itself or through the modules that it imports: its change needs a new backend.
 * @param {ViteDevServer} vite
 * @param {string} file
 */
export function backendImports(vite, file) {
  /** @type {Set<ModuleNode>} */
  const seen = new Set();
  /** @type {(module: ModuleNode | undefined) => boolean} */
  const visit = module => {
    if (!module || seen.has(module)) return false;
    seen.add(module);
    return module.file === file || [...module.importedModules].some(visit);
  };
  return visit(vite.moduleGraph.getModuleById(KERNEL));
}
