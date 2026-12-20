import { describe, expect, onTestFinished, test, vi } from "vitest";
import { Container } from "../di/Container.js";
import { Scheduler, systemScheduler } from "./Scheduler.js";

class Reminder {
  constructor(readonly scheduler: Scheduler = systemScheduler) {}
}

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

describe("the time of an app", () => {
  test("the container gives the time that the app defines to each class that takes one", () => {
    const container = new Container();
    const appTime: Scheduler = { wait: () => Promise.resolve(), timeout: () => AbortSignal.abort() };
    container.setValue(Scheduler, appTime);

    expect(container.get(Reminder).scheduler).toBe(appTime);
  });
});
