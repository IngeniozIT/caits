import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const CAITS = join(import.meta.dirname, "../bin/caits.js");

/**
 * A Stryker that starts a process, as a test that starts a server, then ends without a report: when Stryker ends, the process runs on.
 * With an argument, Stryker does not end.
 */
const STRYKER = `#!/usr/bin/env node
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const left = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
writeFileSync("left.pid", String(left.pid));
writeFileSync("stryker.pid", String(process.pid));
left.unref();
if (process.argv.includes("--waits")) setTimeout(() => {}, 60_000);
`;

/** @type {string[]} */
const folders = [];
/** @type {number[]} */
const processes = [];
afterEach(() => {
  for (const pid of processes.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The process stopped.
    }
  }
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A project with a code to mutate, and the Stryker of STRYKER in its node_modules. */
function newProject() {
  const root = mkdtempSync(join(tmpdir(), "caits-mutation-test-"));
  folders.push(root);
  /** @type {Record<string, string>} */
  const files = {
    "package.json": '{ "type": "module" }\n',
    "quality/stryker.config.mjs": 'export default { mutate: ["src/**/*.js"] };\n',
    "node_modules/.bin/stryker": STRYKER
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  chmodSync(join(root, "node_modules/.bin/stryker"), 0o755);
  return root;
}

/** @type {(root: string, name: string) => Promise<number>} */
async function pidIn(root, name) {
  const file = join(root, name);
  await expect.poll(() => existsSync(file), { timeout: 10_000 }).toBe(true);
  const pid = Number(readFileSync(file, "utf8"));
  processes.push(pid);
  return pid;
}

/** @type {(pid: number) => "runs" | "stopped"} */
const stateOf = pid => {
  try {
    process.kill(pid, 0);
    return "runs";
  } catch {
    return "stopped";
  }
};

/** @type {(root: string, args?: string[]) => import("node:child_process").ChildProcess} */
const mutation = (root, args = []) => spawn(process.execPath, [CAITS, "mutation", ...args], { cwd: root, stdio: "ignore" });

/** @type {(child: import("node:child_process").ChildProcess) => Promise<number | null>} */
const exitCodeOf = child => new Promise(resolve => { child.on("close", resolve); });

describe("caits mutation", () => {
  test("stops what the tests leave running, as a server whose mutant removed its stop, when Stryker ends", async () => {
    const root = newProject();

    const status = await exitCodeOf(mutation(root));

    expect(status).toBe(0);
    const left = await pidIn(root, "left.pid");
    await expect.poll(() => stateOf(left)).toBe("stopped");
  }, 30_000);

  test.for(["SIGINT", "SIGTERM", "SIGHUP"])("on %s, stops Stryker and what its tests started", { timeout: 30_000 }, async signal => {
    const root = newProject();
    const caits = mutation(root, ["--waits"]);
    const stryker = await pidIn(root, "stryker.pid");
    const left = await pidIn(root, "left.pid");

    caits.kill(/** @type {NodeJS.Signals} */ (signal));

    await expect.poll(() => [stateOf(stryker), stateOf(left)]).toEqual(["stopped", "stopped"]);
  });
});
