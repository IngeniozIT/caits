import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { run } from "./e2e.mjs";

/** @type {(() => void)[]} */
const cleanups = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

/**
 * A project whose build and Playwright write in a file the build folder that they get, then end as the plan says. The command runs in
 * the folder of the project, as from its npm script.
 * @param {{ buildExit: number }} plan
 */
function newProject({ buildExit }) {
  const start = process.cwd();
  const root = mkdtempSync(join(tmpdir(), "caits-e2e-"));
  const script = `#!/bin/sh\nprintf '%s' "$CAITS_OUT_DIR" > "$0.out"\n`;
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "tested", private: true, scripts: { build: `node build.mjs && exit ${buildExit}` } }));
  writeFileSync(join(root, "build.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync("build.out", process.env.CAITS_OUT_DIR ?? "");\n`);
  mkdirSync(join(root, "quality"));
  writeFileSync(join(root, "quality", "playwright.config.ts"), "");
  mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(root, "node_modules", ".bin", "playwright"), script);
  chmodSync(join(root, "node_modules", ".bin", "playwright"), 0o755);
  process.chdir(root);
  cleanups.push(() => {
    process.chdir(start);
    rmSync(root, { recursive: true, force: true });
  });
  const outDirOf = (/** @type {string} */ file) => readFileSync(join(root, file), "utf8");
  return { build: () => outDirOf("build.out"), playwright: () => outDirOf(join("node_modules", ".bin", "playwright.out")) };
}

/** @param {string | undefined} outDir */
function givenTheBuildFolder(outDir) {
  const before = process.env.CAITS_OUT_DIR;
  if (outDir === undefined) delete process.env.CAITS_OUT_DIR;
  else process.env.CAITS_OUT_DIR = outDir;
  cleanups.push(() => {
    if (before === undefined) delete process.env.CAITS_OUT_DIR;
    else process.env.CAITS_OUT_DIR = before;
  });
}

const SLOW = { timeout: 30_000 };

describe("caits e2e", () => {
  test("builds the app in a folder of its own, and the tests run that build: dist, which npm start serves, stays as it is", SLOW, async () => {
    givenTheBuildFolder(undefined);
    const project = newProject({ buildExit: 0 });

    const status = await run([]);

    expect(status).toBe(0);
    expect([project.build(), project.playwright()]).toEqual(["node_modules/.caits/e2e", "node_modules/.caits/e2e"]);
  });

  test("builds the app in the folder that caits check gives it, and the tests run that build", SLOW, async () => {
    givenTheBuildFolder("node_modules/.caits/check/test%3Ae2e");
    const project = newProject({ buildExit: 0 });

    await run([]);

    expect([project.build(), project.playwright()]).toEqual(["node_modules/.caits/check/test%3Ae2e", "node_modules/.caits/check/test%3Ae2e"]);
  });

  test("a build that fails runs no test, and gives its exit code", SLOW, async () => {
    givenTheBuildFolder(undefined);
    const project = newProject({ buildExit: 3 });

    const status = await run([]);

    expect(status).toBe(3);
    expect(() => project.playwright()).toThrow("ENOENT");
  });

  test("a project without quality/playwright.config.ts gets how to write it, and nothing runs", async () => {
    await expect(run([])).rejects.toThrow("quality/playwright.config.ts is missing: it gives the end-to-end tests. Run `npx caits init .` to write it.");
  });
});
