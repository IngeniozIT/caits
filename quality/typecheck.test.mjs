import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";

const CAITS = join(import.meta.dirname, "../bin/caits.js");

/** @type {string[]} */
const folders = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

/** @type {(root: string, files: Record<string, string>) => void} */
function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

/**
 * A project whose code imports the package `title`. The Marko type check, Marko and TypeScript are those of CAITS.
 * @param {Record<string, unknown>} [options] more options of the compiler
 */
function newProject(options = {}) {
  const root = mkdtempSync(join(tmpdir(), "caits-typecheck-"));
  folders.push(root);
  write(root, {
    "package.json": '{ "type": "module" }\n',
    "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, noEmit: true, module: "nodenext", ...options }, include: ["src"] }),
    "src/index.ts": 'import { title } from "title";\n\nexport const heading: string = title;\n',
    "node_modules/title/package.json": '{ "name": "title", "type": "module", "types": "./index.d.ts" }\n',
    "node_modules/title/index.d.ts": "export declare const title: string;\n"
  });
  for (const name of [".bin", "marko", "@marko", "typescript"]) symlinkSync(join(import.meta.dirname, "../node_modules", name), join(root, "node_modules", name));
  return root;
}

/** @type {(root: string) => { status: number | null; output: string }} */
function typecheck(root) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CAITS, "typecheck"], { cwd: root, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  return { status, output: stdout + stderr };
}

describe("caits typecheck", () => {
  test("finds the error that a change of a package brings, after a check without error", () => {
    const root = newProject();
    expect(typecheck(root).status).toBe(0);

    write(root, { "node_modules/title/index.d.ts": "export declare const title: number;\n" });
    const { status, output } = typecheck(root);

    expect(output).toContain("Type 'number' is not assignable to type 'string'.");
    expect(status).toBe(1);
  }, 30_000);

  test("finds it too when the project keeps the results of the check in a file of its choice", () => {
    const root = newProject({ tsBuildInfoFile: "./cache/types.tsbuildinfo" });
    expect(typecheck(root).status).toBe(0);
    expect(existsSync(join(root, "cache/types.tsbuildinfo"))).toBe(true);

    write(root, { "node_modules/title/index.d.ts": "export declare const title: number;\n" });
    const { status, output } = typecheck(root);

    expect(output).toContain("Type 'number' is not assignable to type 'string'.");
    expect(status).toBe(1);
  }, 30_000);

  test("in a project without tsconfig.json, gives the error of the Marko type check", () => {
    const root = newProject();
    rmSync(join(root, "tsconfig.json"));

    const { status, output } = typecheck(root);

    expect(output).toContain("Could not find tsconfig.json or jsconfig.json");
    expect(status).toBe(1);
  }, 30_000);
});
