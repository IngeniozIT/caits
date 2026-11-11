import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { REPORT } from "./mutation-summary.mjs";

const SOURCE = "export function isLong(text: string) {\n  return text.length > 10;\n}\n";

/** @type {string[]} */
const folders = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

/**
 * `caits mutation-summary --survivors`, on a report of Stryker with the mutants of one file, all on its line 2: in a pipe, or with the
 * colors of a terminal.
 * @param {{ status: string; statusReason?: string }[]} mutants
 * @param {boolean} [colored]
 * @param {string[]} [args]
 */
function summary(mutants, colored = false, args = ["--survivors"]) {
  const root = mkdtempSync(join(tmpdir(), "caits-mutation-summary-"));
  folders.push(root);
  mkdirSync(join(root, "reports/mutation"), { recursive: true });
  const report = { files: { "src/long.ts": { source: SOURCE, mutants: mutants.map((m, i) => ({ id: String(i), mutatorName: "EqualityOperator", replacement: "text.length >= 10", location: { start: { line: 2, column: 9 }, end: { line: 2, column: 25 } }, ...m })) } } };
  writeFileSync(join(root, REPORT), JSON.stringify(report));
  const { FORCE_COLOR: _force, NO_COLOR: _no, ...env } = process.env;
  const { status, stdout } = spawnSync(process.execPath, [join(import.meta.dirname, "../bin/caits.js"), "mutation-summary", ...args], { cwd: root, env: { ...env, ...(colored ? { FORCE_COLOR: "1" } : { NO_COLOR: "1" }) }, encoding: "utf8" });
  return { status, output: stdout };
}

describe("caits mutation-summary", () => {
  test("gives the score of each file, and the mutants that survived", () => {
    const { status, output } = summary([{ status: "Killed", statusReason: "AssertionError: expected true to be false" }, { status: "Timeout" }, { status: "Survived" }]);

    expect(status).toBe(0);
    expect(output).toContain("Mutation score: 66.7%  (2 killed of 3 valid mutants)");
    expect(output).toContain("  67%  src/long.ts  (killed 2, survived 1, no coverage 0)\n");
    expect(output).toContain("L2 [survived] EqualityOperator: return text.length > 10;  →  text.length >= 10");
  });

  test("does not count as killed a mutant whose tests ended in an error that is not a failed test, says why, and fails", () => {
    const { status, output } = summary([{ status: "Killed", statusReason: "AssertionError: expected true to be false" }, { status: "RuntimeError", statusReason: "Test runner crashed.\nTypeError: x is not a function" }]);

    expect(status).toBe(1);
    expect(output).toContain("Mutation score: 50.0%  (1 killed of 2 valid mutants)");
    expect(output).toContain("  50%  src/long.ts  (killed 1, survived 0, no coverage 0, not judged 1)");
    expect(output).toContain("L2 [not judged] EqualityOperator: return text.length > 10;  →  text.length >= 10\n          Test runner crashed.\n");
    expect(output).toContain("1 mutant is not judged: its tests ended in an error that is not a failed test, and Stryker leaves it out of the score. Run the mutation tests again; when it comes back, write a test that sees what it changes.");
  });

  test("counts as killed a mutant that the clock stopped, and lists it: it loops without end, or survives on a machine too loaded", () => {
    const { status, output } = summary([{ status: "Timeout" }, { status: "Timeout", statusReason: "Hit limit reached (5/4)" }]);

    expect(status).toBe(0);
    expect(output).toContain("Mutation score: 100.0%  (2 killed of 2 valid mutants)");
    expect(output.match(/L2 \[clock\]/g)).toEqual(["L2 [clock]"]);
    expect(output).toContain("L2 [clock] EqualityOperator: return text.length > 10;  →  text.length >= 10\n");
    expect(output).toContain("\n1 mutant ran past its time on the clock, and counts as killed: it loops without end, or survives on a machine too loaded. It is listed with [clock].\n");
  });

  test("without --survivors, gives the number of mutants that the clock stopped, and says how to list them", () => {
    const { output } = summary([{ status: "Timeout" }, { status: "Timeout" }], false, []);

    expect(output).not.toContain("[clock]");
    expect(output).toContain("\n2 mutants ran past their time on the clock, and count as killed: each loops without end, or survives on a machine too loaded. --survivors lists them.\n");
  });

  test("passes under 100% when nothing fails: the threshold is that of Stryker", () => {
    expect(summary([{ status: "Killed" }, { status: "Survived" }, { status: "CompileError" }]).status).toBe(0);
  });

  describe("in a terminal", () => {
    const red = (/** @type {string} */ text) => `\u001b[31m${text}\u001b[39m`;
    const green = (/** @type {string} */ text) => `\u001b[32m${text}\u001b[39m`;
    const bold = (/** @type {string} */ text) => `\u001b[1m${text}\u001b[22m`;
    const cyan = (/** @type {string} */ text) => `\u001b[36m${text}\u001b[39m`;
    const dim = (/** @type {string} */ text) => `\u001b[2m${text}\u001b[22m`;
    const yellow = (/** @type {string} */ text) => `\u001b[33m${text}\u001b[39m`;

    test("colors the score in red when a mutant survived, the path in cyan, and each part of a survivor", () => {
      const { output } = summary([{ status: "Killed", statusReason: "AssertionError" }, { status: "Survived" }], true);

      expect(output).toContain(`${red(bold("Mutation score: 50.0%  (1 killed of 2 valid mutants)"))}\n`);
      expect(output).toContain(`${red("  50%")}  ${cyan("src/long.ts")}  (killed 1, survived 1, no coverage 0)\n`);
      expect(output).toContain(`        ${dim("L2")} ${red("[survived]")} ${yellow("EqualityOperator")}: return text.length > 10;  ${dim("→")}  text.length >= 10\n`);
    });

    test("colors the score in green when every mutant is killed", () => {
      const { output } = summary([{ status: "Killed", statusReason: "AssertionError" }], true);

      expect(output).toContain(`${green(bold("Mutation score: 100.0%  (1 killed of 1 valid mutants)"))}\n`);
      expect(output).toContain(`${green(" 100%")}  ${cyan("src/long.ts")}`);
    });

    test("colors in red the mutants that are not judged, and dims why", () => {
      const { output } = summary([{ status: "RuntimeError", statusReason: "Test runner crashed." }, { status: "RuntimeError" }], true);

      expect(output).toContain(`${red("[not judged]")} ${yellow("EqualityOperator")}: return text.length > 10;  ${dim("→")}  text.length >= 10\n          ${dim("Test runner crashed.")}\n`);
      expect(output).toContain(red("2 mutants are not judged: their tests ended in an error that is not a failed test, and Stryker leaves them out of the score. Run the mutation tests again; when one comes back, write a test that sees what it changes."));
    });
  });
});
