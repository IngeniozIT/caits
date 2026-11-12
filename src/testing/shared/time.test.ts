import { describe, expect, test } from "vitest";
import { flushPromises } from "./time.js";

describe("flushPromises", () => {
  test("waits until the promises that run have done what they can: a chain of them is done, a timer is not", async () => {
    const done: string[] = [];
    const chain = async (depth: number): Promise<void> => {
      if (depth === 0) {
        done.push("chain");
        return;
      }
      await Promise.resolve();
      await chain(depth - 1);
    };
    void chain(50);
    const timer = setTimeout(() => { done.push("timer"); }, 1000);
    await flushPromises();
    clearTimeout(timer);
    expect(done).toEqual(["chain"]);
  });
});
