import { describe, expect, onTestFinished, test, vi } from "vitest";
import { systemScheduler } from "./Scheduler.js";

describe("the time of the computer", () => {
  test("waits the time given", async () => {
    const start = performance.now();
    await systemScheduler.wait(5);
    expect(performance.now() - start).toBeGreaterThanOrEqual(4);
  });

  test("a signal that aborts during the wait ends it at once, and leaves no timer behind", async () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const leave = new AbortController();
    const waiting = systemScheduler.wait(60_000, leave.signal);
    leave.abort();
    await waiting;
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a signal that aborted already ends the wait at once", async () => {
    await systemScheduler.wait(60_000, AbortSignal.abort());
  });

  test("a deadline aborts once its time passed, with a TimeoutError", async () => {
    const deadline = systemScheduler.timeout(5);
    expect(deadline.aborted).toBe(false);
    await new Promise(resolve => { deadline.addEventListener("abort", resolve); });
    expect((deadline.reason as DOMException).name).toBe("TimeoutError");
  });
});
