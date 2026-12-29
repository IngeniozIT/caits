import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ESLint } from "eslint";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const REPOSITORY = join(import.meta.dirname, "..");

/**
 * A project with the ESLint configuration of CAITS in quality/caits/, as `caits update` writes it, and a route: the configuration writes
 * the types of the routes first. It uses the packages of CAITS.
 */
function newProject() {
  const root = mkdtempSync(join(tmpdir(), "caits-eslint-"));
  /** @type {Record<string, string>} */
  const files = {
    "package.json": '{ "type": "module" }\n',
    "tsconfig.json": '{ "include": ["src"] }\n',
    "quality/vite.config.ts": 'import marko from "@marko/run/vite";\nexport default { plugins: [marko()] };\n',
    "src/routes/_frontend/+page.marko": "<h1>Notes</h1>\n"
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  mkdirSync(join(root, "quality/caits"));
  copyFileSync(join(REPOSITORY, "template/caits/eslint.js"), join(root, "quality/caits/eslint.js"));
  mkdirSync(join(root, "node_modules/@ingenioz-it"), { recursive: true });
  for (const name of ["@eslint", "@marko", "marko", "typescript-eslint"]) symlinkSync(join(REPOSITORY, "node_modules", name), join(root, "node_modules", name));
  symlinkSync(REPOSITORY, join(root, "node_modules/@ingenioz-it/caits"));
  return root;
}

/** @type {string} */
let root;
/** @type {ESLint} */
let eslint;
beforeAll(() => {
  root = newProject();
  eslint = new ESLint({ cwd: root, overrideConfigFile: join(root, "quality/caits/eslint.js") });
});
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

/**
 * Writes a file of the project with this text, then gives what the rules no-restricted-… refuse in it, as `rule: message`, and the error
 * that keeps ESLint from reading it. The types of the lint read only the files on the disk.
 * @param {string} path
 * @param {string} text
 */
async function refusals(path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
  const [{ messages }] = await eslint.lintText(text, { filePath: join(root, path) });
  return messages.filter(({ fatal, ruleId }) => fatal || ruleId?.startsWith("no-restricted-")).map(({ ruleId, message }) => `${ruleId}: ${message}`);
}

const PROCESS_REFUSED = /^no-restricted-globals: Unexpected use of 'process'\. the frontend reads a variable in its di\.ts/;

describe("the ESLint configuration of CAITS", () => {
  test("lets a test of a real adapter of the backend wait with setTimeout: it meets another program, the disk or the network", async () => {
    expect(await refusals("src/backend/notes/infra/files.infra.test.ts", "export const waited = new Promise(resolve => { setTimeout(resolve, 10); });\n")).toEqual([]);
  }, 30_000);

  test("refuses process in a test of the frontend", async () => {
    expect(await refusals("src/frontend/notes/notes.test.ts", "export const mode = process.env.MODE;\n")).toEqual([expect.stringMatching(PROCESS_REFUSED)]);
  }, 30_000);

  test("refuses process in a test of a real adapter of the frontend", async () => {
    expect(await refusals("src/frontend/notes/infra/storage.infra.test.ts", "export const mode = process.env.MODE;\n")).toEqual([expect.stringMatching(PROCESS_REFUSED)]);
  }, 30_000);

  test.for([
    { way: "through z", text: 'import { z } from "zod";\n\nexport const note = z.object({});\n', refusal: /^no-restricted-syntax: z\.object drops the keys/ },
    { way: "imported alone", text: 'import { object } from "zod";\n\nexport const note = object({});\n', refusal: /^no-restricted-imports: 'object' import from 'zod' is restricted\. z\.object drops the keys/ }
  ])("refuses z.object in a context map, $way", { timeout: 30_000 }, async ({ text, refusal }) => {
    expect(await refusals("src/backend/notes/context-map.ts", text)).toEqual([expect.stringMatching(refusal)]);
  });
});
