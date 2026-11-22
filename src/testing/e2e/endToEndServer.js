// The server of the app of a worker of the end-to-end tests. JavaScript, not TypeScript: Playwright loads it with Node, which strips no
// types in node_modules, where a project installs the kernel.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";

/** @import { ChildProcess } from "node:child_process" */

/**
 * The server of the app that a worker of the end-to-end tests runs.
 * @typedef {object} EndToEndServer
 * @property {string} url Where the pages and the requests of the tests reach it.
 * @property {() => Promise<void>} reboot Boots its backend again, in the environment of the server: the new backend builds each of its
 *   dependencies again, as a data folder that its di.<environment>.ts gives with a factory. A boot that fails throws, with what the server
 *   printed.
 * @property {() => string} output What the server printed since the last reboot: what a test that fails shows.
 * @property {() => Promise<void>} stop Closes the IPC channel: the server closes, as on SIGTERM, and ends.
 */

/**
 * @typedef {object} EndToEndServerOptions
 * @property {string} root The folder of the project: the build of the app is in it.
 * @property {Readonly<Record<string, string>>} [env] The variables of the environment of the server, besides those of the tests: the
 *   fakes of the programs that the app runs.
 * @property {string} [outDir] The build folder, as quality/caits/vite.ts writes it: CAITS_OUT_DIR, or dist.
 */

/**
 * The next message of the server that this says is the one.
 * @param {ChildProcess} child
 * @param {(message: Record<string, unknown>) => boolean} isIt
 * @returns {Promise<Record<string, unknown>>}
 */
function answerOf(child, isIt) {
  return new Promise(resolve => {
    /** @param {unknown} message */
    const heard = message => {
      // A message that is not an object has none of the fields that the tool reads.
      /** @type {Record<string, unknown>} */
      const answer = Object.assign({}, message);
      if (!isIt(answer)) return;
      child.off("message", heard);
      resolve(answer);
    };
    child.on("message", heard);
  });
}

/**
 * Starts the production build of the app, as `npm start` does, but with an IPC channel: the server listens on a free port, which it
 * chooses as it listens and tells. Two servers never get the same port: a port that a test would choose before the server listens could
 * be taken meanwhile, by any connection of the computer. The server runs with the environment of the tests and the variables given, and
 * ends once its channel closes: when the worker stops, even killed, no server outlives it with its port.
 * @param {EndToEndServerOptions} options
 * @returns {Promise<EndToEndServer>}
 */
export async function startEndToEndServer({ root, env = {}, outDir = process.env.CAITS_OUT_DIR || "dist" }) {
  const entry = join(root, outDir, "index.mjs");
  if (!existsSync(entry)) {
    throw new Error(`${join(outDir, "index.mjs")} is missing: the end-to-end tests run on the production build. Run them with \`npm run test:e2e\`, which builds the app first, or run \`npm run build\` first.`);
  }
  const child = spawn(process.execPath, [entry], { cwd: root, stdio: ["ignore", "pipe", "pipe", "ipc"], env: { ...process.env, ...env, PORT: "0" } });
  let printed = "";
  const print = (/** @type {Buffer} */ chunk) => { printed += chunk.toString(); };
  child.stdout?.on("data", print);
  child.stderr?.on("data", print);
  /** @type {Promise<number | null>} */
  const exited = new Promise(resolve => { child.once("exit", code => { resolve(code); }); });
  /**
   * The end of the server while the tool waits for it: an error, with what the server printed.
   * @param {string} doing
   * @returns {Promise<never>}
   */
  const ended = doing => exited.then(code => { throw new Error(`The server of the app ended ${doing}, with ${String(code)}:\n${printed}`); });

  const { port } = await Promise.race([answerOf(child, message => typeof message.port === "number"), ended("as it started")]);
  return {
    url: `http://127.0.0.1:${String(port)}`,
    reboot: async () => {
      printed = "";
      const answering = answerOf(child, message => "rebooted" in message || "failed" in message);
      child.send("reboot");
      const answer = await Promise.race([answering, ended("as its backend booted again")]);
      // The answer comes on the IPC channel, and what the server printed before it on its pipes: Node reads them in any order. One more
      // turn of the event loop reads the pipes that were ready with the answer.
      await nextTurn();
      if ("failed" in answer) throw new Error(`The backend of the app did not boot: ${String(answer.failed)}\n${printed}`);
    },
    output: () => printed,
    stop: async () => {
      if (child.connected) child.disconnect();
      await exited;
    }
  };
}
