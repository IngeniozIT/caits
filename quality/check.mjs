// `caits check <script>… [--then <script>…]…`: runs the npm scripts of the checks at once, then tells which pass and which fail. It shows
// the output of the checks that fail, and only theirs: a check that passes takes one line, for the developer and for an AI agent, who
// reads less. --then starts a step: its checks run once those of the step before passed, and not at all when one failed. The checks that
// take long and load the processor, as the end-to-end and the mutation tests, run one after the other, after the quick checks: each has
// the processor for itself, and none runs for nothing when a quick check fails.
// The builds of Marko and the starts of Vitest write their files in the build folder: the checks that run at once would empty the
// folder of each other. Each check gets a folder of its own in CAITS_OUT_DIR, which quality/caits/vite.ts reads: the name of its script,
// where each character that is not a letter, a digit, - or _ is written as in a URL (test:unit gives test%3Aunit), so that two scripts
// never share a folder; a script given twice is refused. The end-to-end tests build in dist/ all the same: `npm start` runs dist/index.mjs.
// A check ends with its script: what its script leaves running in the background stops then, and keeps no check waiting.
// In a terminal, the report has colors, and so has the output of a check that fails: the checks run with FORCE_COLOR. In a pipe (an AI
// agent, a log), the report and the checks have none: they run with NO_COLOR.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { colors, painterOf } from "./terminal.mjs";

export const OUT_DIRS = "node_modules/.caits/check";

/** The signals that stop a command of CAITS, and the processes that it started with it. @type {NodeJS.Signals[]} */
export const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

/** How long the output of a check may still come, after its script ends, from what it left running before it stops. */
const LAST_OUTPUT = 2000;

/** @type {(file: string) => unknown} */
const readJson = file => JSON.parse(readFileSync(file, "utf8"));

/** The build folder of a check, in OUT_DIRS: the name of its script, which no other script has. @type {(script: string) => string} */
const outDirOf = script => join(OUT_DIRS, encodeURIComponent(script).replace(/[!'()*.~]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`));

/** @param {number} milliseconds */
const durationOf = milliseconds => {
  const seconds = Math.round(milliseconds / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
};

/** The word that starts a step of checks, which run once those of the step before passed. */
export const THEN = "--then";

/** @param {string[]} args the npm scripts of the checks, the steps apart with --then */
export async function run(args) {
  return check(process.cwd(), args);
}

/**
 * The steps of the checks: the npm scripts between two --then.
 * @param {string[]} args
 * @returns {string[][]}
 */
const stepsOf = args => args.reduce((steps, arg) => arg === THEN ? [...steps, []] : [...steps.slice(0, -1), [...steps[steps.length - 1], arg]], /** @type {string[][]} */ ([[]]));

/** @type {(count: number) => string} */
const checksOf = count => count === 1 ? "1 check" : `${count} checks at once`;

/**
 * Runs each npm script of `args` in the project of `root`, each in a group of processes of its own: the end of a check, the end of the
 * command, Ctrl+C, the end of the terminal (SIGHUP) or SIGTERM stop the servers and the workers that a check starts. The scripts of a step
 * run at once; --then starts the next step, once all the checks of the step before passed. `print` gets each line of the report, and
 * `paint` colors its parts. Gives the exit code: 0 when all the checks pass.
 * @param {string} root
 * @param {string[]} args the npm scripts of the checks, the steps apart with --then
 * @param {(line: string) => void} [print]
 * @param {import("./terminal.mjs").Paint} [paint]
 * @returns {Promise<number>}
 */
export async function check(root, args, print = line => console.log(line), paint = painterOf(process.stdout)) {
  const steps = stepsOf(args);
  const scripts = steps.flat();
  if (scripts.length === 0) {
    print(paint("red", "Give the npm scripts of the checks: caits check typecheck lint test"));
    return 1;
  }
  if (steps.some(step => step.length === 0)) {
    print(paint("red", `Give at least one check before and after each ${THEN}: caits check typecheck lint ${THEN} test:e2e`));
    return 1;
  }
  // npm says nothing of a missing script when it runs silent: the command names them, and runs nothing.
  const manifest = join(root, "package.json");
  if (!existsSync(manifest)) {
    print(paint("red", "This folder has no package.json, so it has no npm scripts to check: run caits check in the folder of the project."));
    return 1;
  }
  const known = /** @type {{ scripts?: Record<string, string> }} */ (readJson(manifest)).scripts ?? {};
  const missing = scripts.filter(script => !Object.hasOwn(known, script));
  if (missing.length > 0) {
    print(paint("red", `package.json has no script ${missing.join(", ")}.`));
    return 1;
  }
  const twice = [...new Set(scripts.filter((script, index) => scripts.indexOf(script) !== index))];
  if (twice.length > 0) {
    const last = twice.length > 1 ? ` and ${twice[twice.length - 1]}` : "";
    print(paint("red", `Give each check once: ${twice.slice(0, twice.length > 1 ? -1 : 1).join(", ")}${last} ${twice.length > 1 ? "are" : "is"} given twice.`));
    return 1;
  }
  const width = Math.max(...scripts.map(script => script.length));
  const started = Date.now();
  /** @type {ReturnType<typeof start>[]} the checks that run */
  let running = [];
  const stop = () => { for (const job of running) job.stop(); };
  /**
   * Ctrl+C (SIGINT) exits with 130, SIGTERM with 143, the end of the terminal (SIGHUP) with 129, as a shell tells a command that a signal
   * stops. The checks run in groups of their own, out of the terminal: the command stops them.
   * @param {NodeJS.Signals} signal
   */
  const interrupt = signal => { stop(); process.exit(128 + constants.signals[signal]); };
  for (const signal of SIGNALS) process.once(signal, interrupt);
  try {
    /** @type {{ script: string; passed: boolean; duration: number; output: string }[]} */
    const results = [];
    /** @type {string[]} the checks of the steps after a step that failed */
    let notRun = [];
    for (const [index, step] of steps.entries()) {
      print(index === 0 ? paint("dim", `${checksOf(step.length)}: ${step.join(", ")}`) : `\n${paint("dim", `Then ${checksOf(step.length)}: ${step.join(", ")}`)}`);
      running = step.map(script => start(root, script, colors(paint)));
      results.push(...await Promise.all(running.map(async job => {
        const result = await job.done;
        print(`${result.passed ? paint("green", "✓") : paint("red", "✗")} ${job.script.padEnd(width)}  ${paint("dim", durationOf(result.duration))}`);
        return { script: job.script, ...result };
      })));
      if (results.some(result => !result.passed)) {
        notRun = steps.slice(index + 1).flat();
        break;
      }
    }
    for (const script of notRun) print(`${paint("dim", "-")} ${script.padEnd(width)}  ${paint("dim", "not run")}`);
    const failed = results.filter(result => !result.passed);
    for (const { script, output } of failed) print(`\n${paint("bold", `── ${script} ──`)}\n${output.trimEnd()}`);
    const total = durationOf(Date.now() - started);
    const skipped = notRun.length === 0 ? "" : ` ${notRun.length} did not run, as a check of a step before failed: ${notRun.join(", ")}.`;
    // A check alone is named: `test:e2e passed in 9s.`, not `All 1 checks passed`.
    const [alone] = scripts.length === 1 ? scripts : [];
    const passed = alone === undefined ? `All ${scripts.length} checks passed in ${total}.` : `${alone} passed in ${total}.`;
    const names = failed.map(({ script }) => script).join(", ");
    print(failed.length === 0
      ? `\n${paint(["green", "bold"], passed)}`
      : `\n${paint(["red", "bold"], alone === undefined ? `${failed.length} of ${scripts.length} checks failed: ${names}.${skipped}` : `${alone} failed.`)}`);
    return failed.length === 0 ? 0 : 1;
  } finally {
    for (const signal of SIGNALS) process.off(signal, interrupt);
    stop();
  }
}

/**
 * Starts `npm run <script>`, with its build folder, and keeps its output: with the colors of its tool when the report has colors.
 * The check ends when its script ends: then its group stops, what the script left running in the background with it, and the output
 * that is still in the pipes comes, for LAST_OUTPUT at most. A process that the script left holds the pipes open: the end of the pipes
 * would come with its own end only.
 * @param {string} root
 * @param {string} script
 * @param {boolean} colored
 */
function start(root, script, colored) {
  const began = Date.now();
  const { FORCE_COLOR: _force, NO_COLOR: _no, ...rest } = process.env;
  const env = { ...rest, ...(colored ? { FORCE_COLOR: "1" } : { NO_COLOR: "1" }), CAITS_OUT_DIR: outDirOf(script) };
  const child = spawn("npm", ["run", "--silent", script], { cwd: root, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  const stop = () => {
    try {
      if (child.pid) process.kill(-child.pid);
    } catch {
      // The group stopped already.
    }
  };
  /** @type {Promise<{ passed: boolean; duration: number; output: string }>} */
  const done = new Promise(resolve => {
    child.on("error", error => resolve({ passed: false, duration: Date.now() - began, output: `${output}${error.message}\n` }));
    child.on("exit", code => {
      const duration = Date.now() - began;
      stop();
      const late = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, LAST_OUTPUT);
      child.on("close", () => {
        clearTimeout(late);
        resolve({ passed: code === 0, duration, output });
      });
    });
  });
  return { script, done, stop };
}
