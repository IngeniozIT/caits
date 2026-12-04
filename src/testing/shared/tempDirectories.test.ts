import { existsSync } from "node:fs";
import { readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test, TestRunner } from "vitest";
import { tempDirectories, useTempDirectories } from "./tempDirectories.js";

describe("tempDirectories", () => {
  test("gives a new empty folder at each call, in the temporary folder of the system", async () => {
    const { make, removeAll } = tempDirectories();
    const made = [await make(), await make(), await make()];

    expect(new Set(made).size).toBe(3);
    expect(made.map(directory => dirname(directory))).toEqual([tmpdir(), tmpdir(), tmpdir()]);
    expect(await readdir(made[1])).toEqual([]);
    await removeAll();
  });

  test("removes the folders, with what they hold", async () => {
    const { make, removeAll } = tempDirectories();
    const made = [await make(), await make()];
    await writeFile(join(made[0], "notes.txt"), "written by a test");

    await removeAll();

    expect(made.filter(directory => existsSync(directory))).toEqual([]);
  });

  test("a folder that a test removed itself is no trouble: the others are removed", async () => {
    const { make, removeAll } = tempDirectories();
    const [kept, removedByATest] = [await make(), await make()];
    await rm(removedByATest, { recursive: true });

    await removeAll();

    expect(existsSync(kept)).toBe(false);
  });
});

describe("useTempDirectories", () => {
  const make = useTempDirectories();

  test("removes its folders once the tests of its suite are done", async ({ task }) => {
    const folder = await make();
    const suite = task.suite!;

    for (const hook of TestRunner.getSuiteHooks(suite).afterAll) await hook(suite);

    expect(existsSync(folder)).toBe(false);
  });
});
