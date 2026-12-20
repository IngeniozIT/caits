import { Token } from "../Token.js";

/**
 * The time of the code that waits: a wait, or a deadline. The kernel waits through it, and so can the adapters of an app: a test gives them
 * a FakeScheduler (`@ingenioz-it/caits/testing/…`), which it moves forward, and waits for no real time.
 */
export interface Scheduler {
  /** Waits `ms` milliseconds; a signal that aborts meanwhile ends the wait at once. */
  wait(ms: number, signal?: AbortSignal): Promise<void>;
  /** A signal that aborts once `ms` milliseconds passed, with a TimeoutError, as AbortSignal.timeout does: the deadline of a step. */
  timeout(ms: number): AbortSignal;
}

/** A parameter `scheduler: Scheduler = systemScheduler` keeps its default value until the app defines this token in its container. */
export const Scheduler = new Token<Scheduler>();

/** The time of the computer. */
export const systemScheduler: Scheduler = {
  wait: (ms, signal) => new Promise(resolve => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const end = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal?.addEventListener("abort", end);
  }),
  timeout: ms => AbortSignal.timeout(ms)
};
