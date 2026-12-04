import { getEventListeners } from "node:events";
import { describe, expect, test } from "vitest";
import { FakeScheduler } from "./FakeScheduler.js";

describe("the time of a test", () => {
  test("a wait does not end before its time", async () => {
    const scheduler = new FakeScheduler();
    let waited = false;
    void scheduler.wait(100).then(() => { waited = true; });

    await scheduler.advance(99);

    expect([waited, scheduler.pending]).toEqual([false, 1]);
  });

  test("a wait ends once the test moves the time to its end", async () => {
    const scheduler = new FakeScheduler();
    let waited = false;
    void scheduler.wait(100).then(() => { waited = true; });

    await scheduler.advance(100);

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
  });

  test("a signal that aborts during a wait ends it at once, and the wait leaves the time", async () => {
    const scheduler = new FakeScheduler();
    const leave = new AbortController();
    const waiting = scheduler.wait(1000, leave.signal);
    leave.abort();
    await waiting;
    expect(scheduler.pending).toBe(0);
  });

  test("a signal that aborted already ends the wait at once, which never enters the time", async () => {
    const scheduler = new FakeScheduler();
    await scheduler.wait(1000, AbortSignal.abort());
    expect(scheduler.pending).toBe(0);
  });

  test("a signal that aborts ends its own wait only: the other waits run until their time", async () => {
    const scheduler = new FakeScheduler();
    const leave = new AbortController();
    const done: string[] = [];
    void scheduler.wait(10, leave.signal).then(() => { done.push("left"); });
    void scheduler.wait(20).then(() => { done.push("20"); });
    leave.abort();
    await scheduler.advance(19);
    expect([done, scheduler.pending]).toEqual([["left"], 1]);
  });

  test("a wait that the time ended lets go of its signal, which a request may keep for many waits", async () => {
    const scheduler = new FakeScheduler();
    const request = new AbortController();
    const waiting = scheduler.wait(5, request.signal);
    expect(getEventListeners(request.signal, "abort")).toHaveLength(1);
    await scheduler.advance(5);
    await waiting;
    expect(getEventListeners(request.signal, "abort")).toHaveLength(0);
  });

  test("a deadline aborts once the time reaches it, with the TimeoutError that AbortSignal.timeout gives", async () => {
    const scheduler = new FakeScheduler();
    const deadline = scheduler.timeout(50);
    await scheduler.advance(49);
    expect(deadline.aborted).toBe(false);
    await scheduler.advance(1);
    const reason = deadline.reason as DOMException;
    expect([deadline.aborted, reason.name, reason.message]).toEqual([true, "TimeoutError", "The operation was aborted due to timeout"]);
  });
});
