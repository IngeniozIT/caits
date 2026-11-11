import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { concurrencyOf } from "./concurrency.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/** The folder of a project, with its .env file when it has one. */
function project(env?: string): string {
  const folder = mkdtempSync(join(tmpdir(), "caits-concurrency-"));
  folders.push(folder);
  if (env !== undefined) writeFileSync(join(folder, ".env"), env);
  return folder;
}

describe("concurrencyOf", () => {
  test("gives the number of processes of the .env file of the project, or the share of the cores of the processor, as Stryker reads them", () => {
    expect(concurrencyOf(project("PORT=3177\nMUTATION_CONCURRENCY=12\n"), {})).toBe("12");
    expect(concurrencyOf(project("MUTATION_CONCURRENCY=25%\n"), {})).toBe("25%");
  });

  test.for([["1"], ["32"], ["1%"], ["9%"], ["50%"], ["100%"]])("%s is a number of processes, or a share of the cores", ([value]) => {
    expect(concurrencyOf(project(), { MUTATION_CONCURRENCY: value })).toBe(value);
  });

  test("a variable of the environment wins over the file; an empty one, in the environment or in the file, counts as none", () => {
    expect(concurrencyOf(project("MUTATION_CONCURRENCY=12\n"), { MUTATION_CONCURRENCY: "1" })).toBe("1");
    expect(concurrencyOf(project("MUTATION_CONCURRENCY=12\n"), { MUTATION_CONCURRENCY: "" })).toBe("12");
    expect(concurrencyOf(project("MUTATION_CONCURRENCY=\n"), {})).toBeUndefined();
    expect(concurrencyOf(project(), {})).toBeUndefined();
  });

  test.for([["0"], ["012"], ["12a"], ["a12"], ["-4"], ["2.5"], ["0%"], ["05%"], ["101%"], ["150%"], ["50 %"], ["%50"], ["half"]])("%s is an error, which names the variable and where it is", ([value]) => {
    const rule = "it is a number of processes from 1, or a share of the cores of the processor from 1% to 100%.";
    expect(() => concurrencyOf(project(`MUTATION_CONCURRENCY=${value}\n`), {})).toThrow(`MUTATION_CONCURRENCY is "${value}" in .env: ${rule}`);
    expect(() => concurrencyOf(project(), { MUTATION_CONCURRENCY: value })).toThrow(`MUTATION_CONCURRENCY is "${value}" in the environment: ${rule}`);
  });

  test("by default, reads the environment of the process", () => {
    vi.stubEnv("MUTATION_CONCURRENCY", "3");

    expect(concurrencyOf(project())).toBe("3");
  });

  test("the .env.example of a new project gives no number: Stryker takes that of its configuration", () => {
    expect(concurrencyOf(project(readFileSync(join(import.meta.dirname, "../../template/project/env.example"), "utf8")), {})).toBeUndefined();
  });
});
