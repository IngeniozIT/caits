import { describe, expect, test } from "vitest";
import { run } from "./e2e.mjs";

describe("caits e2e", () => {
  test("a project without quality/playwright.config.ts gets how to write it, and nothing runs", async () => {
    await expect(run([])).rejects.toThrow("quality/playwright.config.ts is missing: it gives the end-to-end tests. Run `npx caits init .` to write it.");
  });
});
