// `caits mutation`: the mutation tests (Stryker, with quality/stryker.config.mjs), then the score of each file and the mutants that
// survived, whether Stryker passed or not. Stryker alone ends with its threshold when the score is too low: the survivors say what to fix.
// Stryker stops the tests of a mutant that run too long, and counts the mutant as killed: the mutant may make the code loop without end.
// Its counter stops most of these loops, as it counts the runs of the code of the mutant, whatever the load of the machine. The clock
// stops the rest, with three times the time of the tests without the mutant (quality/caits/stryker.mjs): a mutant that survives, which
// runs the most tests, stays under it on a loaded machine. The summary lists the mutants that the clock stopped. A mutant whose test files
// failed to load is killed: its code throws as soon as a test imports it, every time, as a failed test does, where Stryker counts an
// error outside the tests. The run fails when a mutant is not judged (`caits mutation-summary`). Without code to mutate, as in a new
// project, Stryker does not run.
// MUTATION_CONCURRENCY, in the environment or the file of variables of the command (--env, else .env), gives how many processes test the
// mutants at once: a number, or a share of the cores of the processor. Without it, Stryker takes that of the configuration: half of the
// cores.
// Stryker keeps the results of a run (incremental mode), and tests again only the mutants whose code or tests changed. It sees no change
// of the dependencies or of the configuration: when package.json, package-lock.json, tsconfig.json, a *.config.* file, a file of quality/
// or the version of Node changes, every mutant runs again. --force runs them all. A mutant that survived, that no test ran, or that was
// not judged runs again each time: Stryker knows no test that runs a static mutant, and would not see the new test that kills it.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, globSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SIGNALS } from "./check.mjs";
import { readJson } from "./json.mjs";
import { REPORT, run as summary } from "./mutation-summary.mjs";

/** The configuration of Stryker in a project: it imports the defaults of CAITS (quality/caits/stryker.mjs). */
export const STRYKER_CONFIG = "quality/stryker.config.mjs";

/** The page of the report, which Stryker writes with the report in a line of its script (quality/caits/stryker.mjs). */
const PAGE = "reports/mutation/index.html";

/** The line of the page that holds the report. */
const PAGE_REPORT = /^( *app\.report = ).*;$/m;

/** Where Stryker keeps the results of a run for the next one, unless the configuration gives another file. */
const INCREMENTAL = "reports/stryker-incremental.json";

/** The results that a run tests again, whatever changed: the mutants that Stryker did not kill. */
const UNKILLED = new Set(["Survived", "NoCoverage", "RuntimeError"]);

/** The files that Stryker does not compare from one run to the next, but that change the results: the dependencies and the configuration. */
const INPUTS = ["package.json", "package-lock.json", "tsconfig.json", "*.config.*", "quality/**/*"];

/** How Stryker starts the reason of an error outside the tests: then come the test files that failed to load, then the other errors. */
const OUTSIDE = "An error occurred outside of a test run: ";

/** A test file that failed to load, as Stryker gives it on a line of its own: `<its path>: <the message>`. */
const LOAD_FAILURE = /^\/.*\.(?:test|spec)\.[cm]?[jt]sx?: /;

/** The temporary folders of the runs, in the temporary folder of the system: `caits-mutation-<pid of their run>-<random>`. */
const TEMPORARY = /^caits-mutation-(\d+)-/;

/** @typedef {{ status: string; statusReason?: string; mutatorName: string; replacement?: string; location: { start: { line: number; column: number }; end: { line: number; column: number } } }} Mutant */
/** @typedef {{ files: Record<string, { mutants: Mutant[] }> }} Report */

/**
 * @param {string[]} args the options of Stryker
 * @param {string} [config] the configuration of Stryker: a module, or JSON
 * @returns {Promise<number>} the exit code of Stryker, or 1 when a mutant is not judged
 */
export async function run(args, config = STRYKER_CONFIG) {
  if (!existsSync(config)) throw new Error(`${config} is missing: it gives the configuration of the mutation tests. Run \`npx caits init .\` to write it.`);
  // A run that stops before its report must not show the summary of the run before.
  rmSync(REPORT, { force: true });
  const { mutate, thresholds, incremental, incrementalFile = INCREMENTAL } = await optionsOf(config);
  // Without a pattern of code, Stryker warns that it found no file to mutate, then runs the tests without changing anything.
  if (Array.isArray(mutate) && mutate.length === 0) {
    console.log(`No file matches mutate in ${config}: the mutation tests have no code to change yet.`);
    return 0;
  }
  removeOrphans();
  // The tests write their temporary files in a folder of this run: a test that Stryker stops cannot remove them. In WSL, the temporary
  // folder of the system is in memory.
  const temporary = mkdtempSync(join(tmpdir(), `caits-mutation-${process.pid}-`));
  try {
    // The number of MUTATION_CONCURRENCY comes before the options of the command: a --concurrency there wins over it.
    const concurrency = process.env.MUTATION_CONCURRENCY || undefined;
    const kept = incremental === true ? keptResults(incrementalFile) : undefined;
    if (kept !== undefined && !kept.stale && existsSync(incrementalFile)) forgetUnkilled(incrementalFile);
    const options = [...(concurrency === undefined ? [] : ["--concurrency", concurrency]), ...(kept?.stale ? ["--force"] : []), ...args];
    const status = await stryker([config, ...options], temporary);
    if (!existsSync(REPORT)) return status;
    if (kept !== undefined) writeFileSync(kept.file, kept.key);
    const report = withLoadFailuresKilled(/** @type {Report} */ (readJson(REPORT)));
    writeFileSync(REPORT, JSON.stringify(report));
    // The page shows the report too: Stryker breaks each < apart, so that no text of the report ends the script.
    if (existsSync(PAGE)) writeFileSync(PAGE, readFileSync(PAGE, "utf8").replace(PAGE_REPORT, (_, start) => `${start}${JSON.stringify(report).replaceAll("<", '<"+"')};`));
    console.log("");
    return summary(["--survivors"], { breakAt: thresholds?.break ?? null }) || status;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

/**
 * Runs Stryker in a group of processes of its own. When Stryker ends, the group stops: what its tests left running stops with it, as the
 * server of a test whose mutant removed the stop of the server. Ctrl+C, SIGTERM and the end of the terminal (SIGHUP) go to the group too:
 * the group is out of the terminal, which sends them to this command only.
 * @param {string[]} args
 * @param {string} temporary the temporary folder of the tests
 * @returns {Promise<number>}
 */
function stryker(args, temporary) {
  const running = spawn("npx", ["stryker", "run", ...args], { stdio: "inherit", detached: true, env: { ...process.env, TMPDIR: temporary } });
  /** @param {NodeJS.Signals} signal */
  const stop = signal => {
    try {
      if (running.pid) process.kill(-running.pid, signal);
    } catch {
      // The group stopped already.
    }
  };
  for (const signal of SIGNALS) process.on(signal, stop);
  /** @type {Promise<number>} */
  const ended = new Promise((resolve, reject) => {
    running.on("error", reject);
    running.on("close", code => resolve(code ?? 1));
  });
  return ended.finally(() => {
    for (const signal of SIGNALS) process.off(signal, stop);
    stop("SIGKILL");
  });
}

/**
 * The test files of the mutant failed to load, and nothing else: each line of its reason is a test file that failed to load. An error
 * after the tests, or a message on more than one line, has a line that is not one, and the mutant stays not judged.
 * @type {(mutant: Mutant) => boolean}
 */
const failedToLoad = ({ status, statusReason }) => status === "RuntimeError" && typeof statusReason === "string" && statusReason.startsWith(OUTSIDE)
  && statusReason.slice(OUTSIDE.length).split("\n").every(line => LOAD_FAILURE.test(line));

/**
 * The report, where a mutant whose test files failed to load is killed.
 * @param {Report} report
 * @returns {Report}
 */
function withLoadFailuresKilled(report) {
  const files = Object.fromEntries(Object.entries(report.files).map(([file, data]) => [file, {
    ...data,
    mutants: data.mutants.map(mutant => failedToLoad(mutant) ? { ...mutant, status: "Killed", statusReason: `The test files that import its code failed to load. ${mutant.statusReason}` } : mutant)
  }]));
  return { ...report, files };
}

/** @typedef {{ mutate?: unknown; thresholds?: { break?: number | null }; incremental?: unknown; incrementalFile?: string }} Options */

/**
 * The options of the configuration that this command reads: the patterns of the code to mutate, the threshold `break`, the score under
 * which Stryker fails, none by default, and whether Stryker keeps its results, and in which file.
 * @param {string} config
 * @returns {Promise<Options>}
 */
async function optionsOf(config) {
  const module = config.endsWith(".json") ? { default: readJson(config) } : /** @type {{ default: unknown }} */ (await import(pathToFileURL(resolve(config)).href));
  return /** @type {Options} */ (module.default);
}

/**
 * The results that Stryker keeps from the run before: the key of the dependencies and of the configuration, in a file next to them, and
 * whether they are stale. They are stale when Stryker kept results without this key, or with another one: Stryker would reuse them.
 * @param {string} incrementalFile
 * @returns {{ file: string; key: string; stale: boolean }}
 */
function keptResults(incrementalFile) {
  const file = `${incrementalFile}.key`;
  const key = keyOfInputs();
  const stale = existsSync(incrementalFile) && (!existsSync(file) || readFileSync(file, "utf8") !== key);
  if (stale) console.log("The dependencies or the configuration changed since the last run: every mutant runs again.\n");
  return { file, key, stale };
}

/**
 * Removes from the results that Stryker keeps the mutants that it did not kill: those that survived, that no test ran, or that were not
 * judged. Stryker tests them again.
 * @param {string} incrementalFile
 */
function forgetUnkilled(incrementalFile) {
  const kept = /** @type {Partial<Report>} */ (readJson(incrementalFile));
  for (const data of Object.values(kept.files ?? {})) data.mutants = data.mutants.filter(({ status }) => !UNKILLED.has(status));
  writeFileSync(incrementalFile, JSON.stringify(kept));
}

/** The key of the dependencies and of the configuration: the version of Node, and the path and content of each file of INPUTS. */
function keyOfInputs() {
  const hash = createHash("sha256").update(process.version);
  for (const file of globSync(INPUTS, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort()) {
    hash.update(`\0${file}\0`).update(readFileSync(file));
  }
  return hash.digest("hex");
}

/** Removes the temporary folders whose run no longer runs: Ctrl+C and `caits check` stop a run before its end. */
function removeOrphans() {
  for (const entry of readdirSync(tmpdir())) {
    const pid = TEMPORARY.exec(entry)?.[1];
    if (pid === undefined || runs(Number(pid))) continue;
    try {
      rmSync(join(tmpdir(), entry), { recursive: true, force: true });
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code;
      // The folder of another user.
      if (code !== "EACCES" && code !== "EPERM") throw error;
    }
  }
}

/** @param {number} pid */
function runs(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process runs, but belongs to another user.
    return /** @type {NodeJS.ErrnoException} */ (error).code === "EPERM";
  }
}
