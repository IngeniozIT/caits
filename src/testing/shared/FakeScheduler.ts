import type { Scheduler } from "../../time/Scheduler.js";
import { flushPromises } from "./time.js";

/** A wait or a deadline that the time of the test ends. */
type Due = { readonly at: number; readonly end: () => void };

/**
 * The time of a test: its waits and its deadlines end only when the test moves the time forward with `advance`. A test checks so what the
 * code does once a delay passed, at once, and that it does nothing before.
 */
export class FakeScheduler implements Scheduler {
  private time = 0;
  private dues: Due[] = [];

  wait(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise(resolve => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const left = () => {
        this.dues = this.dues.filter(each => each !== due);
        resolve();
      };
      const due: Due = {
        at: this.time + ms,
        end: () => {
          signal?.removeEventListener("abort", left);
          resolve();
        }
      };
      signal?.addEventListener("abort", left);
      this.dues.push(due);
    });
  }

  timeout(ms: number): AbortSignal {
    const deadline = new AbortController();
    this.dues.push({ at: this.time + ms, end: () => { deadline.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")); } });
    return deadline.signal;
  }

  /** How many waits and deadlines run: those that the code started, and that neither the time nor their signal ended. */
  get pending(): number {
    return this.dues.length;
  }

  /**
   * Moves the time `ms` milliseconds forward: each wait and each deadline that falls due meanwhile ends, the earliest first, and the
   * promises run after each one, as in the time of the computer.
   */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      await flushPromises();
      const next = this.dues.filter(due => due.at <= end).reduce<Due | undefined>((first, due) => first === undefined || due.at < first.at ? due : first, undefined);
      if (next === undefined) break;
      this.dues = this.dues.filter(due => due !== next);
      this.time = next.at;
      next.end();
    }
    this.time = end;
  }
}
