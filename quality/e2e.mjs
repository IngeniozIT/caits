// `caits e2e`: builds the app, then runs the end-to-end tests of quality/playwright.config.ts on the production build. No server runs
// for all of them: each worker of Playwright starts a server of the app of its own, on a free port, and the backend of each test boots
// anew at its first request (@ingenioz-it/caits/testing/e2e).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";

export const PLAYWRIGHT_CONFIG = "quality/playwright.config.ts";

const OUT_DIR = "node_modules/.caits/e2e";

/**
 * Stops a process that runs in a group of processes of its own, and the processes that it started.
 * @param {import("node:child_process").ChildProcess} child
 */
function stopGroup(child) {
  try {
    if (child.pid) process.kill(-child.pid);
  } catch {
    // The group stopped already.
  }
}

/**
 * Runs a command in a group of processes of its own, as the terminal would, and gives its exit code, or the error of a command that
 * does not start. `started` gets the process.
 * @param {string} command
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 * @param {(child: import("node:child_process").ChildProcess) => void} started
 * @returns {Promise<number>}
 */
function runGroup(command, args, env, started) {
  // It reads nothing from the terminal: Ctrl+C reaches this command, which stops the group.
  const child = spawn(command, args, { stdio: ["ignore", "inherit", "inherit"], detached: true, env });
  started(child);
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", code => resolve(code ?? 1));
  });
}

/**
 * Builds the app (`npm run build`) in the build folder CAITS_OUT_DIR, which quality/caits/vite.ts reads, then runs Playwright, whose
 * workers run that build. Without CAITS_OUT_DIR, the build goes in OUT_DIR: dist/ holds the build that `npm start` serves, and a test
 * run would replace it while it runs. A build that fails runs no test. A project without end-to-end tests passes, as with Vitest: a part of
 * an app that serves only an API, or only pages, has nothing to test end to end yet. The end of the command stops what runs, also when Ctrl+C (SIGINT) or
 * `caits check` (SIGTERM) stops it: the exit code then tells the signal, 130 or 143.
 * @param {string[]} args the arguments of Playwright
 * @returns {Promise<number>}
 */
export async function run(args) {
  if (!existsSync(join(process.cwd(), PLAYWRIGHT_CONFIG))) throw new Error(`${PLAYWRIGHT_CONFIG} is missing: it gives the end-to-end tests. Run \`npx caits init .\` to write it.`);
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let running;
  const keep = (/** @type {import("node:child_process").ChildProcess} */ child) => { running = child; };
  /** @param {NodeJS.Signals} signal */
  const interrupt = signal => {
    if (running) stopGroup(running);
    process.exit(128 + constants.signals[signal]);
  };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  const env = { ...process.env, CAITS_OUT_DIR: process.env.CAITS_OUT_DIR || OUT_DIR };
  try {
    const built = await runGroup("npm", ["run", "build"], env, keep);
    if (built !== 0) return built;
    return await runGroup("npx", ["playwright", "test", "--config", PLAYWRIGHT_CONFIG, "--pass-with-no-tests", ...args], env, keep);
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    if (running) stopGroup(running);
  }
}
