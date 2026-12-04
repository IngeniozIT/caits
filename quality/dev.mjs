// `caits dev`: runs the development server (dev-server.mjs) in a process of its own, and starts a new process when the backend or the
// Vite configuration changes: the timers, the turns and the reactions of the backend end with their process, and none runs beside the
// next backend. The server stops first, as on SIGTERM: it lets the requests, the turns and the reactions that run end, until its grace
// ends.
import { fork } from "node:child_process";
import { existsSync, watch } from "node:fs";
import { constants } from "node:os";
import { fileURLToPath } from "node:url";
import { painterOf } from "./terminal.mjs";

export const VITE_CONFIG = "quality/vite.config.ts";
export const OUT_DIR = "node_modules/.caits/dev";
/** The exit code of a server whose backend or configuration changed: the command starts a new one. */
export const RESTART = 75;
/** The folders of the project whose changes start again a server that ended on an error: its code, and its configuration. */
const WATCHED = ["src", "quality"];
const SERVER = fileURLToPath(new URL("./dev-server.mjs", import.meta.url));

/**
 * @param {string[]} args the arguments of the server
 * @returns {Promise<void>}
 */
export function run(args) {
  if (!existsSync(VITE_CONFIG)) return Promise.reject(new Error(`${VITE_CONFIG} is missing: it gives the configuration of Vite. Run \`npx caits init .\` to write it.`));
  supervise(SERVER, args, WATCHED);
  return Promise.resolve();
}

/**
 * @typedef {object} SuperviseOptions
 * @property {{ on(event: "SIGINT" | "SIGTERM", listener: (signal: NodeJS.Signals) => void): unknown }} [events] Where the signals come:
 *   the process by default.
 * @property {(code: number) => void} [exit] Ends the command: process.exit by default.
 * @property {(message: string) => void} [report] Says that the server ended on an error: in red, on the console, by default.
 */

/**
 * Runs the server in a process of its own, with the arguments and the terminal of the command:
 * - a server that ends with RESTART gives its place to a new one, once its process ended: never two backends at once;
 * - a server that ends on an error said why: the command waits for the next change of a watched folder, then starts a new one. A change
 *   that came while the server ran starts it at once: the server read its files before the change, maybe;
 * - SIGINT (Ctrl+C) or SIGTERM passes on to the server, which closes: the command then ends with its exit code, or with 128 and the
 *   number of the signal that ended it. Ctrl+C reaches the server too, in the group of the terminal: the server counts it once. Without a
 *   server, the command ends at once, with 0.
 * The server has an IPC channel: when the command ends, even killed, the server closes as on SIGTERM.
 * @param {string} server the module of the server
 * @param {string[]} args
 * @param {string[]} watched
 * @param {SuperviseOptions} [options]
 */
export function supervise(server, args, watched, {
  events = process,
  exit = code => process.exit(code),
  report = message => { console.error(`\n${painterOf(process.stderr)("red", message)}`); }
} = {}) {
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let running;
  let changed = false;
  let stopping = false;
  const watchers = watched.map(folder => watch(folder, { recursive: true }, () => {
    if (running || stopping) changed = true;
    else start();
  }));
  /** @param {number} code */
  const end = code => {
    for (const watcher of watchers) watcher.close();
    exit(code);
  };
  const start = () => {
    changed = false;
    running = fork(server, args, { stdio: "inherit" });
    running.once("exit", (code, signal) => {
      running = undefined;
      if (stopping) end(code ?? 128 + constants.signals[/** @type {NodeJS.Signals} */ (signal)]);
      else if (code === RESTART) start();
      else {
        report(`The development server stopped. Correct the error: it starts again at the next change in ${watched.map(folder => `${folder}/`).join(" or ")}.`);
        if (changed) start();
      }
    });
  };
  /** @param {NodeJS.Signals} signal */
  const stop = signal => {
    stopping = true;
    if (running) running.kill(signal);
    else end(0);
  };
  events.on("SIGINT", stop);
  events.on("SIGTERM", stop);
  start();
}
