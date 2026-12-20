import type { MessageBus } from "./MessageBus.js";
import { reportToConsole, type ReportError } from "./ReportError.js";

/**
 * Sends an input DTO once, when the backend starts: what an HTTP controller does for a request, with the start of the backend for the
 * trigger. Its use case starts what serves while the backend runs, as the watch of a folder or the stream of another program, and its
 * handler publishes an event at each change that it sees. What it opens, a dependency that the container built closes when the backend
 * stops (`Symbol.dispose`). An error is reported, never thrown: the backend starts anyway.
 */
export abstract class StartController<Dto extends object> {
  constructor(private readonly bus: MessageBus, private readonly reportError: ReportError = reportToConsole) {}

  protected abstract toDto(): Dto | Promise<Dto>;

  /** Sends the DTO of the start, and waits for its handler. */
  async start(): Promise<void> {
    try {
      await this.bus.send(await this.toDto());
    } catch (error) {
      this.reportError(error);
    }
  }
}
