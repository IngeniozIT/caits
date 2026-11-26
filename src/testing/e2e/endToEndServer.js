// The server of the app of a worker of the end-to-end tests. JavaScript, not TypeScript: Playwright loads it with Node, which strips no
// types in node_modules, where a project installs the kernel.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";

/** @import { ChildProcess } from "node:child_process" */

/**
 * The server of the app that a worker of the end-to-end tests runs.
 * @typedef {object} EndToEndServer
 * @property {string} url Where the pages and the requests of the tests reach it.
 * @property {(env: Readonly<Record<string, string>>) => Promise<void>} startTest Starts a test: the server stops the backend, if one
 *   runs, and boots it again at the first request of the test, with these variables over those of the server. The new backend builds each
 *   of its dependencies again.
 * @property {(work: () => Promise<void>) => Promise<void>} beforeBoot Runs the work before the backend of the test boots: a request that
 *   comes meanwhile waits for the work. It throws, and runs nothing, once the first request of the test came.
 * @property {() => Promise<Error | undefined>} endTest Ends the test: the server stops its backend. It gives the error of the boot of the
 *   backend of the test, if it failed.
 * @property {() => string} output What the server printed since the start of the test: what a test that fails shows.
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
 * The first message of the server: the port on which it listens.
 * @param {ChildProcess} child
 * @returns {Promise<unknown>}
 */
function portOf(child) {
  return new Promise(resolve => {
    child.once("message", (/** @type {unknown} */ message) => { resolve(/** @type {{ port?: unknown }} */ (Object.assign({}, message)).port); });
  });
}

/**
 * The answer of the server to the message of this id: its next message with the same id.
 * @param {ChildProcess} child
 * @param {string} id
 * @returns {Promise<Record<string, unknown>>}
 */
function answerTo(child, id) {
  return new Promise(resolve => {
    /** @param {unknown} message */
    const heard = message => {
      // A message that is not an object has none of the fields that the tool reads.
      /** @type {Record<string, unknown>} */
      const answer = Object.assign({}, message);
      if (answer.id !== id) return;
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

  const port = await Promise.race([portOf(child), ended("as it started")]);
  /**
   * Sends a message to the server. A server that ended gets nothing, and the send fails without a word: what the tool waits for then is
   * the end of the server, which tells what it printed.
   * @param {Record<string, unknown>} message
   */
  const tell = message => { child.send(message, () => {}); };
  /**
   * Sends a message to the server, with an id of its own, and waits for its answer, which has the same id.
   * @param {Record<string, unknown>} message
   * @param {string} doing what the server does, for the error when it ends meanwhile
   */
  const ask = (message, doing) => {
    const id = randomUUID();
    const answering = answerTo(child, id);
    tell({ ...message, id });
    return Promise.race([answering, ended(doing)]);
  };
  /** @type {Readonly<Record<string, string>>} */
  let testEnv = {};
  return {
    url: `http://127.0.0.1:${String(port)}`,
    startTest: async env => {
      printed = "";
      testEnv = env;
      await ask({ kind: "rebootAtNextRequest", env }, "as the test started");
    },
    beforeBoot: async work => {
      const { id, held } = await ask({ kind: "holdBoot" }, "as the test wrote its data");
      if (!held) throw new Error("The backend of the test booted already: its first request came. A test runs beforeBoot before its first request, a page or a request of `request`.");
      try {
        await work();
      } finally {
        tell({ id, kind: "releaseBoot" });
      }
    },
    endTest: async () => {
      const answer = await ask({ kind: "rebootAtNextRequest", env: testEnv }, "as the test ended");
      // The answer comes on the IPC channel, and what the server printed before it on its pipes: Node reads them in any order. One more
      // turn of the event loop reads the pipes that were ready with the answer.
      await nextTurn();
      return "failed" in answer ? new Error(`The backend of the test did not boot: ${String(answer.failed)}`) : undefined;
    },
    output: () => printed,
    stop: async () => {
      if (child.connected) child.disconnect();
      await exited;
    }
  };
}
