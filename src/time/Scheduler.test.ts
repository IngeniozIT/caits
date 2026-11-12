import { describe, expect, test } from "vitest";
import { systemScheduler } from "./Scheduler.js";

describe("the time of the computer", () => {
  test("waits the time given, or until its signal aborts", async () => {
    const start = performance.now();
    await systemScheduler.wait(5);
    expect(performance.now() - start).toBeGreaterThanOrEqual(4);

    const leave = new AbortController();
    const waiting = systemScheduler.wait(60_000, leave.signal);
    leave.abort();
    await waiting;
    await systemScheduler.wait(60_000, AbortSignal.abort());
  });

  test("a deadline aborts once its time passed, with a TimeoutError", async () => {
    const deadline = systemScheduler.timeout(5);
    expect(deadline.aborted).toBe(false);
    await new Promise(resolve => { deadline.addEventListener("abort", resolve); });
    expect((deadline.reason as DOMException).name).toBe("TimeoutError");
  });
});
