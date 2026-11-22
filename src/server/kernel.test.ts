import { describe, expect, test, vi } from "vitest";
import type { Backend, Schedule } from "../di/createBackend.js";
import { flushPromises } from "../testing/shared/time.js";

/** The kernel, the backend, the rooms and the request of the same fresh modules. */
const fresh = async () => {
  vi.resetModules();
  return { ...await import("./kernel.js"), ...await import("../di/backend.js"), ...await import("../messaging/Rooms.js"), ...await import("../messaging/Request.js") };
};

/** A clock that the test turns: each timer, with its rhythm, and how many times it was cancelled. */
function testClock() {
  const timers: { every: number; turn: () => void; cancelled: number }[] = [];
  const schedule: Schedule = (every, turn) => {
    const timer = { every, turn, cancelled: 0 };
    timers.push(timer);
    return () => { timer.cancelled++; };
  };
  return { timers, schedule };
}

describe("the kernel of the server", () => {
  test("boots the backend with the entries of the di.ts of the contexts, and starts its timers and its event controllers", async () => {
    const clock = testClock();
    const { boot, backend, Rooms, Request } = await fresh();
    await boot({ schedule: clock.schedule });
    await flushPromises();
    const written: string[] = [];
    const request = new Request(new globalThis.Request("http://localhost/"));
    backend().get(Rooms).join(request, "greetings");
    backend().get(Rooms).open(request, { send: text => { written.push(text); }, close: () => {} });

    expect(clock.timers.map(({ every }) => every)).toEqual([60_000]);
    clock.timers[0].turn();
    await flushPromises();

    expect(written).toEqual(['{"event":"greeted","data":{"name":"world"}}']);
  });

  test("a backend that cannot start stops at once, and its boot fails: nothing serves with it", async () => {
    const { boot, backend, Rooms, Request } = await fresh();
    let booted: Backend | undefined;
    const schedule = () => {
      booted = backend();
      throw new Error("no clock");
    };

    await expect(boot({ schedule })).rejects.toThrow("no clock");

    const closed: number[] = [];
    booted?.get(Rooms).open(new Request(new globalThis.Request("http://localhost/")), { send: () => {}, close: code => { closed.push(code); } });
    expect(closed).toEqual([1001]);
    expect(backend()).not.toBe(booted);
  });

  test("gives what stops it: the timers, then the backend once the requests that the server still serves ended, which the next use starts again", async () => {
    const clock = testClock();
    const { boot, backend } = await fresh();
    const stop = await boot({ schedule: clock.schedule });
    const booted = backend();
    let requestsEnd: () => void = () => {};
    let stopped = false;

    const stopping = stop(new Promise<void>(resolve => { requestsEnd = resolve; }), new AbortController().signal).then(() => { stopped = true; });
    await flushPromises();
    expect([clock.timers[0].cancelled, stopped]).toEqual([1, false]);
    expect(backend()).toBe(booted);
    requestsEnd();
    await stopping;

    expect(backend()).not.toBe(booted);
  });

  test("without options, boots the backend on the timers of Node; what it gives stops the backend once the grace ended, even when a request still runs", async () => {
    vi.useFakeTimers();
    try {
      const { boot, backend } = await fresh();
      const stop = await boot();
      const booted = backend();
      const told: unknown[] = [];
      booted.subscribeToContexts(event => told.push(event));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(told).toHaveLength(1);

      await stop(new Promise(() => {}), AbortSignal.abort());
      await vi.advanceTimersByTimeAsync(60_000);

      expect(told).toHaveLength(1);
      expect(backend()).not.toBe(booted);
    } finally {
      vi.useRealTimers();
    }
  });
});
