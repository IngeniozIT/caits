import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { RESTART, run, supervise } from "./dev.mjs";

/**
 * A server that does, at each of its starts, what its plan says, and writes what it does in its log:
 * - restart: it ends with RESTART;
 * - fail: it ends with 1;
 * - failOnFile: it ends with 1 once the file `fail` of its folder is there;
 * - run: it runs until SIGINT or SIGTERM, then ends with 0;
 * - die: it runs, and SIGTERM ends it at once.
 */
const SERVER = `import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
const [log, plan] = process.argv.slice(2);
const write = line => { appendFileSync(log, line + "\\n"); };
const starts = existsSync(log) ? readFileSync(log, "utf8").split("\\n").filter(line => line.startsWith("start")).length : 0;
const action = plan.split(",")[starts];
write("start " + action);
process.on("disconnect", () => { process.exit(0); });
if (action === "restart") process.exit(${RESTART});
if (action === "fail") process.exit(1);
if (action === "failOnFile") setInterval(() => { if (existsSync(join(dirname(log), "fail"))) process.exit(1); }, 10);
if (action === "run") for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { write("stopped"); process.exit(0); });
setInterval(() => {}, 60_000);
`;

const SLOW = { timeout: 10_000 };

/** @type {(() => Promise<void>)[]} */
const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

/** A folder with the server, its log, and a folder that the command watches. */
function newProject() {
  const root = mkdtempSync(join(tmpdir(), "caits-dev-"));
  const watched = join(root, "src");
  mkdirSync(watched);
  writeFileSync(join(root, "server.mjs"), SERVER);
  const log = join(root, "server.log");
  const signals = new EventEmitter();
  /** @type {number[]} */
  const exits = [];
  /** @type {string[]} */
  const reports = [];
  const lines = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  /** @param {string} plan */
  const start = plan => {
    supervise(join(root, "server.mjs"), [log, plan], [watched], {
      events: signals,
      exit: code => { exits.push(code); },
      report: message => { reports.push(message); }
    });
  };
  // A test that fails leaves no server behind: the signal stops it, and the command closes its watchers as it ends.
  cleanups.push(async () => {
    if (exits.length === 0) signals.emit("SIGTERM", "SIGTERM");
    await expect.poll(() => exits.length, SLOW).toBe(1);
    rmSync(root, { recursive: true, force: true });
  });
  return { root, watched, signals, exits, reports, lines, start };
}


describe("caits dev", () => {
  test("in a project without the configuration of Vite, gives a promise that refuses, and says how to get the file", async () => {
    const start = process.cwd();
    const folder = mkdtempSync(join(tmpdir(), "caits-dev-"));
    process.chdir(folder);
    try {
      const running = run([]);

      expect(running).toBeInstanceOf(Promise);
      await expect(running).rejects.toThrow("quality/vite.config.ts is missing: it gives the configuration of Vite. Run `npx caits init .` to write it.");
    } finally {
      process.chdir(start);
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("caits dev, the process of the server", () => {
  test("starts the server in a process of its own, and a new one each time that it ends with RESTART: never two at once", async () => {
    const project = newProject();
    project.start("restart,restart,run");
    await expect.poll(project.lines, SLOW).toEqual(["start restart", "start restart", "start run"]);

    project.signals.emit("SIGTERM", "SIGTERM");

    await expect.poll(() => project.exits, SLOW).toEqual([0]);
    expect([project.lines(), project.reports]).toEqual([["start restart", "start restart", "start run", "stopped"], []]);
  });

  test.for(/** @type {NodeJS.Signals[]} */ (["SIGINT", "SIGTERM"]))("%s passes on to the server: the command ends once it ended, with its exit code", async signal => {
    const project = newProject();
    project.start("run");
    await expect.poll(project.lines, SLOW).toEqual(["start run"]);

    project.signals.emit(signal, signal);

    await expect.poll(() => project.exits, SLOW).toEqual([0]);
    expect(project.lines()).toEqual(["start run", "stopped"]);
  });

  test("a server that the signal ends at once gives the code of the signal: 128 and its number", async () => {
    const project = newProject();
    project.start("die");
    await expect.poll(project.lines, SLOW).toEqual(["start die"]);

    project.signals.emit("SIGTERM", "SIGTERM");

    await expect.poll(() => project.exits, SLOW).toEqual([143]);
  });

  test("a server that ends on an error is reported: the next change of a watched folder starts it again", async () => {
    const project = newProject();
    project.start("fail,run");
    await expect.poll(() => project.reports, SLOW).toHaveLength(1);
    expect([project.lines(), project.reports[0]]).toEqual([["start fail"], expect.stringContaining("starts again at the next change")]);

    writeFileSync(join(project.watched, "fixed.ts"), "export {};\n");

    await expect.poll(project.lines, SLOW).toEqual(["start fail", "start run"]);
    expect(project.exits).toEqual([]);
  });

  test("a change that came while the server ran starts it again at once, once it ends on an error", async () => {
    const project = newProject();
    project.start("failOnFile,run");
    await expect.poll(project.lines, SLOW).toEqual(["start failOnFile"]);

    writeFileSync(join(project.watched, "fixed.ts"), "export {};\n");
    writeFileSync(join(project.root, "fail"), "");

    await expect.poll(project.lines, SLOW).toEqual(["start failOnFile", "start run"]);
    expect(project.reports).toHaveLength(1);
  });

  test("a signal while no server runs ends the command at once, with 0: no change starts a server after it", async () => {
    const project = newProject();
    project.start("fail,run");
    await expect.poll(() => project.reports, SLOW).toHaveLength(1);

    project.signals.emit("SIGTERM", "SIGTERM");
    writeFileSync(join(project.watched, "fixed.ts"), "export {};\n");
    await new Promise(resolve => { setTimeout(resolve, 200); });

    expect([project.exits, project.lines()]).toEqual([[0], ["start fail"]]);
  });
});
