import { describe, expect, test } from "vitest";
import { FakeScheduler } from "./FakeScheduler.js";

describe("the time of a test", () => {
  test("a wait ends once the test moves the time to its end, not before", async () => {
    const scheduler = new FakeScheduler();
    let waited = false;
    void scheduler.wait(100).then(() => { waited = true; });
    await scheduler.advance(99);
    expect([waited, scheduler.pending]).toEqual([false, 1]);
    await scheduler.advance(1);
    expect([waited, scheduler.pending]).toEqual([true, 0]);
  });

  test("the waits end the earliest first, and the promises run after each one: a wait that a wait starts counts from its end", async () => {
    const scheduler = new FakeScheduler();
    const done: string[] = [];
    void scheduler.wait(30).then(() => { done.push("30"); });
    void scheduler.wait(10).then(async () => {
      done.push("10");
      await scheduler.wait(15);
      done.push("10 + 15");
    });
    void scheduler.wait(10).then(() => { done.push("10, second"); });
    await scheduler.advance(30);
    expect(done).toEqual(["10", "10, second", "10 + 15", "30"]);
    await scheduler.advance(0);
    expect(scheduler.pending).toBe(0);
  });

  test("a signal that aborts ends its wait at once, and the wait leaves the time", async () => {
    const scheduler = new FakeScheduler();
    const leave = new AbortController();
    const waiting = scheduler.wait(1000, leave.signal);
    expect(scheduler.pending).toBe(1);
    leave.abort();
    await waiting;
    expect(scheduler.pending).toBe(0);
    await scheduler.wait(1000, AbortSignal.abort());
    expect(scheduler.pending).toBe(0);
    // A wait that the time ended lets go of its signal: an abort after it changes nothing.
    const later = new AbortController();
    const ending = scheduler.wait(5, later.signal);
    await scheduler.advance(5);
    await ending;
    later.abort();
    expect(scheduler.pending).toBe(0);
  });

  test("a deadline aborts with a TimeoutError once the time reaches it", async () => {
    const scheduler = new FakeScheduler();
    const deadline = scheduler.timeout(50);
    await scheduler.advance(49);
    expect(deadline.aborted).toBe(false);
    await scheduler.advance(1);
    expect([deadline.aborted, (deadline.reason as DOMException).name]).toEqual([true, "TimeoutError"]);
  });
});
