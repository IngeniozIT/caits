import { existsSync } from "node:fs";
import { readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { useTempDirectories } from "./tempDirectories.js";

describe("useTempDirectories", () => {
  const made: string[] = [];
  const USING = "in the tests that use them";

  describe(USING, () => {
    const temporary = useTempDirectories();
    beforeAll(async () => {
      made.push(await temporary(), await temporary(), await temporary());
      await writeFile(join(made[0], "notes.txt"), "written by a test");
      // A test may remove a folder itself.
      await rm(made[2], { recursive: true });
    });

    test("gives a new empty folder at each call, in the temporary folder of the system", async () => {
      expect(new Set(made).size).toBe(3);
      expect(made.map(directory => dirname(directory))).toEqual([tmpdir(), tmpdir(), tmpdir()]);
      expect(await readdir(made[1])).toEqual([]);
    });
  });

  test("removes the folders once the tests that use them are done, with what they hold", () => {
    expect(made).toHaveLength(3);
    expect(made.filter(directory => existsSync(directory))).toEqual([]);
  });

  test("a folder that a test removed itself is no trouble: removing the others fails no hook", ({ task }) => {
    const using = task.suite?.tasks.find(each => each.name === USING);
    expect([using?.result?.state, using?.result?.errors]).toEqual(["pass", undefined]);
  });
});
