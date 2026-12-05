import { expect } from "vitest";
import type { DomainEvent } from "../../DomainEvent.js";
import type { TestApplication } from "./applications.js";

type Result = { output: unknown } | { error: unknown };

/**
 * An application test, written as a presentation test: the input DTO, the events the handler publishes, then the output DTO or the error
 * that the message bus gives. The events are checked only when the test says which ones it expects. A test that checks only the events
 * awaits the scenario: the scenario runs when the test awaits it, and an error of the handler fails the test.
 */
export class ApplicationScenario implements PromiseLike<void> {
  private readonly expected: DomainEvent[] = [];
  private checksEvents = false;

  constructor(private readonly app: TestApplication, private readonly dto: object) {}

  expectItToPublish(event: DomainEvent): this {
    this.expected.push(event);
    this.checksEvents = true;
    return this;
  }

  expectItToPublishNothing(): this {
    this.checksEvents = true;
    return this;
  }

  async expectTheOutputToBe(output: object): Promise<void> {
    expect(await this.output()).toStrictEqual(output);
  }

  async expectTheErrorToBe(error: Error): Promise<void> {
    const from = this.app.published.length;
    const result = await this.run();
    if (!("error" in result)) throw new Error(`The message bus gave an output instead of an error: ${JSON.stringify(result.output)}`);
    this.checkTheEventsFrom(from);
    expect(result.error).toStrictEqual(error);
  }

  then<Fulfilled = void, Rejected = never>(
    onFulfilled?: ((value: void) => Fulfilled | PromiseLike<Fulfilled>) | null,
    onRejected?: ((reason: unknown) => Rejected | PromiseLike<Rejected>) | null
  ): Promise<Fulfilled | Rejected> {
    return this.output().then(() => undefined).then(onFulfilled, onRejected);
  }

  private async output(): Promise<unknown> {
    const from = this.app.published.length;
    const result = await this.run();
    if ("error" in result) throw result.error;
    this.checkTheEventsFrom(from);
    return result.output;
  }

  private async run(): Promise<Result> {
    try {
      return { output: await this.app.send(this.dto) };
    } catch (error) {
      return { error };
    }
  }

  private checkTheEventsFrom(from: number): void {
    if (this.checksEvents) expect(this.app.published.slice(from), "the published events").toStrictEqual(this.expected);
  }
}

export const applicationScenario = (app: TestApplication) => ({
  givenTheDto: (dto: object) => new ApplicationScenario(app, dto)
});
