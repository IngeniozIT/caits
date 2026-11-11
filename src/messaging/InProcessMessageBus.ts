import type { MessageBus, Sending } from "./MessageBus.js";

type InputClass<I> = abstract new (...args: never[]) => I;

export class UnknownInputError extends Error {
  constructor(readonly inputName: string) {
    super(`No handler takes ${inputName}: write one next to its DTO, in <use-case>.handler.ts, with execute(input: ${inputName})`);
    this.name = "UnknownInputError";
  }
}

export class DuplicateHandlerError extends Error {
  constructor(readonly inputName: string) {
    super(`A handler already subscribes to ${inputName}`);
    this.name = "DuplicateHandlerError";
  }
}

/** The message bus of one context, in the process: each handler subscribes to the class of the input DTO it handles. */
export class InProcessMessageBus implements MessageBus {
  private handlers = new Map<unknown, (input: object, sending: Sending) => unknown>();

  /**
   * The handler gets the input, and what goes with it: the signal of its request. An object that only names the class as its
   * constructor is no input of the class.
   */
  subscribe<I extends object>(input: InputClass<I>, handler: (input: I, sending: Sending) => unknown): void {
    if (this.handlers.has(input)) throw new DuplicateHandlerError(input.name);
    this.handlers.set(input, (sent, sending) => {
      if (!(sent instanceof input)) throw new UnknownInputError(input.name);
      return handler(sent, sending);
    });
  }

  async send(input: object, sending: Sending = {}): Promise<unknown> {
    const handler = this.handlers.get(input.constructor);
    if (!handler) throw new UnknownInputError(input.constructor.name);
    return await handler(input, sending);
  }
}
