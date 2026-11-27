// The development server of `caits dev`, in the process that the command starts (dev.mjs), as `marko-run dev` serves, on the port PORT
// (3000 when not set, 0 for any free port), which the environment gives, or the file of variables of the command (--env, else .env).
// Before it starts, `marko-run dev` connects to the port of the server and to the port of HMR to find out whether they are free, and
// it waits for an answer with no time limit. With WSL `networkingMode=mirrored`, a connection to a closed port of 127.0.0.1 gets no
// answer, so `marko-run dev` never starts. This server gives both ports, so @marko/run does not check them: PORT, and HMR_PORT
// (24678 when not set), also in the file. Two projects can run their servers at the same time, each with its two ports.
// If a port is already in use, the server stops with EADDRINUSE.
// It uses the Vite configuration of the project, quality/vite.config.ts: Marko, and the plugin of CAITS. The server is that of the adapter
// of CAITS: it boots the backend, and stops it, and the process, on SIGTERM, on SIGINT (Ctrl+C), when the command ends, or on an error
// that nothing handled, which it reports. A server that cannot start, as a backend whose boot fails, reports why, and ends with 1.
// @marko/run writes the entry files of the server in the build folder. `npm run build` (`npm run check` runs it) empties dist/: the
// server writes them in a folder of its own, else it fails at the next change of a file. @marko/vite refuses an entry file whose path
// starts with a dot: the folder is in node_modules/, as the cache of Vite.
import { createServer } from "node:http";
import { loadConfigFromFile } from "vite";
import { adapter, backendImports } from "../src/adapter.js";
import { ADDRESS, portOf } from "../src/server/ports.js";
import { stopOnSignalsAndErrors } from "../src/server/serve.js";
import { OUT_DIR, RESTART, VITE_CONFIG } from "./dev.mjs";
import { painterOf } from "./terminal.mjs";

try {
  await serveTheApp(process.argv.slice(2));
} catch (error) {
  // The stack says what failed, and where: the other fields of an error of Vite repeat the file that it read.
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
}

/**
 * Serves the app, until a file that the backend imports, or the Vite configuration, changes: the server then stops, and ends its process
 * with RESTART.
 * - When the configuration does not load (an error in the file), the server that runs stays: Vite asks again at the next change.
 * - A change that comes while the server starts stops it once it started: the boot of its backend ends first.
 * @param {string[]} args the arguments of the server
 */
async function serveTheApp(args) {
  const port = portOf("PORT");
  const hmrPort = portOf("HMR_PORT");
  const marko = adapter();
  // The adapter of CAITS has the two methods.
  const getEntryFile = marko.getEntryFile?.bind(marko);
  const startDev = marko.startDev?.bind(marko);
  if (!getEntryFile || !startDev) throw new Error(`The adapter ${marko.name} of @marko/run cannot start a development server.`);
  const entry = await getEntryFile();
  // Vite listens for HMR on the host of server.ws, and gives the same host to the browser, which does not reach 0.0.0.0. Vite takes the
  // WebSocket requests of a server of the app, and neither listens on it nor closes it: it listens on 0.0.0.0, and the browser opens the
  // host of its page.
  const hmr = createServer();
  /** @type {Promise<void> | undefined} */
  let closing;
  const close = () => (closing ??= (async () => {
    await (await running).close();
    await new Promise(resolve => { hmr.close(resolve); });
  })());
  let restarting = false;
  const restart = () => {
    if (restarting) return;
    restarting = true;
    void close().catch((/** @type {unknown} */ error) => { console.error(error); }).then(() => { process.exit(RESTART); });
  };
  const running = startDev({
    entry,
    config: {
      root: process.cwd(),
      configFile: VITE_CONFIG,
      build: { outDir: OUT_DIR },
      // Vite reads the port of HMR in server.ws, which the browser opens. @marko/run reads it in server.hmr, and else looks for a free port.
      server: { ws: { port: hmrPort, server: hmr }, hmr: { port: hmrPort } },
      plugins: [restartsOnChange(restart)]
    },
    options: { cwd: process.cwd(), args, port }
  });
  stopOnSignalsAndErrors(close);
  await running;
  // The client of Vite reloads its page once the WebSocket of HMR answers again: it listens once the server listens, else the page would
  // reload before the server answers.
  hmr.listen(hmrPort, ADDRESS);
}

/**
 * A plugin that restarts the server when a file that the backend imports, or the Vite configuration, changes (see serveTheApp).
 * @param {() => void} restart
 * @returns {import("vite").Plugin}
 */
function restartsOnChange(restart) {
  return {
    name: "caits-dev-restart",
    apply: "serve",
    configureServer: server => {
      server.restart = async () => { if (await configurationLoads()) restart(); };
      server.watcher.on("change", file => { if (backendImports(server, file)) restart(); });
    }
  };
}

/** Whether the Vite configuration of the project loads. When it does not, says why. */
async function configurationLoads() {
  try {
    await loadConfigFromFile({ command: "serve", mode: "development" }, VITE_CONFIG, process.cwd(), "silent");
    return true;
  } catch (error) {
    console.error(`\n${painterOf(process.stderr)("red", `${VITE_CONFIG} does not load: the server keeps the configuration that it has.\n${error instanceof Error ? error.message : String(error)}`)}`);
    return false;
  }
}
