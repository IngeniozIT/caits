import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { VITE_CONFIG as DEV_VITE_CONFIG } from "./dev.mjs";
import { OUT_DIR, VITE_CONFIG, writeRouteTypes } from "./route-types.mjs";

/** @type {string[]} */
const folders = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

/** A project with a route, and no types of the routes, as git gives it: it uses the packages of CAITS, and has caches of its own. */
function newProject() {
  const root = mkdtempSync(join(tmpdir(), "caits-route-types-"));
  folders.push(root);
  /** @type {Record<string, string>} */
  const files = {
    "package.json": '{ "type": "module" }\n',
    "tsconfig.json": "{}\n",
    "quality/vite.config.ts": 'import marko from "@marko/run/vite";\nexport default { plugins: [marko()] };\n',
    "src/routes/_backend/api/notes/+handler.ts": "export const GET = Run.GET(() => new Response(\"notes\"));\n",
    "src/routes/_frontend/notes/+page.marko": "<h1>Notes</h1>\n"
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const packages = join(import.meta.dirname, "../node_modules");
  mkdirSync(join(root, "node_modules"));
  for (const name of readdirSync(packages).filter(name => !name.startsWith("."))) symlinkSync(join(packages, name), join(root, "node_modules", name));
  return root;
}

/**
 * The files of a folder, with their text.
 * @param {string} folder
 */
function filesOf(folder) {
  return Object.fromEntries(readdirSync(folder).map(name => [name, readFileSync(join(folder, name), "utf8")]));
}

describe("the types of the routes", () => {
  test("are written with the configuration of Vite that caits dev reads", () => {
    expect(VITE_CONFIG).toBe(DEV_VITE_CONFIG);
  });

  test("are written in .marko-run/routes.d.ts, with the routes of the project", async () => {
    const root = newProject();

    await writeRouteTypes(root);

    const types = readFileSync(join(root, ".marko-run/routes.d.ts"), "utf8");
    expect(types).toContain('"/api/notes"');
    expect(types).toContain('"/notes"');
  }, 30_000);

  test("leave the build folders empty", async () => {
    const root = newProject();

    await writeRouteTypes(root);

    expect(existsSync(join(root, "dist"))).toBe(false);
    expect(existsSync(join(root, OUT_DIR, String(process.pid)))).toBe(false);
  }, 30_000);

  test("leave the dependencies that the development server prepared for the page", async () => {
    const root = newProject();
    const dependencies = join(root, "node_modules/.vite/deps");
    mkdirSync(dependencies, { recursive: true });
    writeFileSync(join(dependencies, "_metadata.json"), '{ "hash": "3c777d67", "browserHash": "3c777d67", "optimized": { "zod": { "file": "zod.js" } } }\n');
    writeFileSync(join(dependencies, "zod.js"), "export const z = {};\n");
    const prepared = filesOf(dependencies);

    await writeRouteTypes(root);

    expect(filesOf(dependencies)).toEqual(prepared);
  }, 30_000);
});
