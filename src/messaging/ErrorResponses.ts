import type { Request } from "./Request.js";

type ErrorClass<E extends Error> = abstract new (...args: never[]) => E;

/**
 * A line of the error responses of a backend context, in its presentation/error-responses.ts: an error class, and the response to each
 * error of this class. `answer` makes it: its response to another error is undefined.
 */
export type Answer = {
  readonly error: ErrorClass<Error>;
  readonly response: (error: unknown, request?: Request) => Response | Promise<Response> | undefined;
};

/**
 * A line of the error responses of a backend context: each controller of the context answers an error of this class, or of a class that
 * extends it, with the response of the function. The function gets the error with its type, and the request, as toErrorResponse gets
 * them; an event controller answers no request, and gives none (`problemOf`): it writes the problem of the response that `problem` made.
 * The file of a context exports its lines: `export default [answer(NoteMissingError, error => problem(404, …)), …]`.
 */
export function answer<E extends Error>(error: ErrorClass<E>, response: (error: E, request?: Request) => Response | Promise<Response>): Answer {
  return { error, response: (thrown, request) => thrown instanceof error ? response(thrown, request) : undefined };
}

/** The lines of the context of each controller, which the backend gave it. */
const given = new WeakMap<object, readonly Answer[]>();

/** Gives a controller the lines of the error responses of its context: the backend gives them with the controller. */
export function giveAnswers(controller: object, answers: readonly Answer[]): void {
  given.set(controller, answers);
}

/**
 * The response of the first line of the context of a controller that answers the error, in their order, or undefined when none answers
 * it: then CAITS answers. An event controller gives no request.
 */
export function answerOf(controller: object, error: unknown, request?: Request): Response | Promise<Response> | undefined {
  for (const line of given.get(controller) ?? []) {
    const response = line.response(error, request);
    if (response !== undefined) return response;
  }
  return undefined;
}
