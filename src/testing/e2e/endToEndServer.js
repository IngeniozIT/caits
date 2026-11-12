// The server of the app of a worker of the end-to-end tests. JavaScript, not TypeScript: Playwright loads it with Node, which strips no
// types in node_modules, where a project installs the kernel.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";

/** @import { ChildProcess } from "node:child_process" */

/**
 * The server of the app that a worker of the end-to-end tests runs.
 * @typedef {object} EndToEndServer
 * @property {string} url Where the pages and the requests of the tests reach it.
 * @property {(files?: Readonly<Record<string, string>>) => Promise<string>} reboot Boots its backend again, empty, on a new data folder in
 *   tmp, with these files: their paths, in the folder, and their texts. Gives the folder. The folder of the test before goes, as its backend
 *   stopped. A boot that fails throws, with what the server printed, and its folder goes: no data folder stays in tmp.
 * @property {() => string} output What the server printed since the last reboot: what a test that fails shows.
 * @property {() => Promise<void>} stop Closes the IPC channel: the server closes, as on SIGTERM, and ends. Then the last data folder goes.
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
 * A path of a file of a test, in its data folder: never out of it.
 * @param {string} folder
 * @param {string} path
 */
function pathIn(folder, path) {
  const inside = normalize(path);
  if (isAbsolute(inside) || inside.split(/[/\\]/)[0] === "..") throw new Error(`The file ${path} of the test is out of its data folder: give a path in it, as profiles/qwen.yaml.`);
  return join(folder, inside);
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
  const newFolder = () => mkdtemp(join(tmpdir(), `${basename(root)}-e2e-`));
  let folder = await newFolder();
  const child = spawn(process.execPath, [entry], { cwd: root, stdio: ["ignore", "pipe", "pipe", "ipc"], env: { ...process.env, ...env, PORT: "0", DATA_DIR: folder } });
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

  /**
   * Removes the folder of a step that failed, which the step made, then throws its error: no folder of the tests stays in tmp.
   * @param {string} failed
   * @returns {(error: unknown) => Promise<never>}
   */
  const removing = failed => async error => {
    await rm(failed, { recursive: true });
    throw error;
  };

  const { port } = await Promise.race([answerOf(child, message => typeof message.port === "number"), ended("as it started")]).catch(removing(folder));
  return {
    url: `http://127.0.0.1:${String(port)}`,
    reboot: async (files = {}) => {
      const next = await newFolder();
      await (async () => {
        for (const [path, text] of Object.entries(files)) {
          const file = pathIn(next, path);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, text);
        }
        printed = "";
        const answering = answerOf(child, message => "rebooted" in message || "failed" in message);
        child.send({ dataDirectory: next });
        const answer = await Promise.race([answering, ended("as its backend booted again")]);
        if ("failed" in answer) throw new Error(`The backend of the app did not boot: ${String(answer.failed)}\n${printed}`);
      })().catch(removing(next));
      // The backend of the test before stopped: nothing writes in its folder any more.
      await rm(folder, { recursive: true, force: true });
      folder = next;
      return next;
    },
    output: () => printed,
    stop: async () => {
      if (child.connected) child.disconnect();
      await exited;
      await rm(folder, { recursive: true, force: true });
    }
  };
}
