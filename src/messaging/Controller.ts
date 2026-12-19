import { answerOf } from "./ErrorResponses.js";
import type { MessageBus } from "./MessageBus.js";
import { reportToConsole, type ReportError } from "./ReportError.js";
import { answered, BodyTooLargeError, CrossSiteRequestError, InvalidInputError, MalformedBodyError, Request, UnsupportedMediaTypeError } from "./Request.js";

// The errors of a request that a controller reads, which its toErrorResponse answers.
export { BodyTooLargeError, CrossSiteRequestError, InvalidInputError, MalformedBodyError, MAX_BODY_SIZE, UnsupportedMediaTypeError } from "./Request.js";

const problemType = (slug: string) => `urn:caits:problem:${slug}`;

/** A problem of RFC 9457: its type, its title, its status, its detail when there is one, and its extensions. */
export type Problem = { readonly type: string; readonly title: string; readonly status: number; readonly detail?: string; readonly [extension: string]: unknown };

/**
 * The response of a problem, which also gives the problem itself, without a read of its body: an event controller writes it in a room
 * (`problemOf`), where no response goes.
 */
export class ProblemResponse extends Response {
  constructor(status: number, readonly problem: Problem) {
    super(JSON.stringify(problem), { status, headers: { "content-type": "application/problem+json" } });
  }
}

/** The response of a problem: `urn:caits:problem:<slug>`, its title, its status, its detail when there is one, and its extensions. */
export function problem(status: number, slug: string, title: string, detail?: string, extensions: Record<string, unknown> = {}): ProblemResponse {
  return new ProblemResponse(status, { type: problemType(slug), title, status, detail, ...extensions });
}

/**
 * The response to an error of the request or of the application. A body that is neither JSON nor a form is a 415, a
 * body too large a 413, a form that a browser sends from another site a 403, a body that is not JSON, or not the form that it says, a
 * 400, a body that toDto refuses a 422 with its issues, and any other error is an internal server error, which is reported and tells
 * nothing.
 */
export function errorResponseOf(error: unknown, reportError: ReportError): Response {
  if (error instanceof UnsupportedMediaTypeError) return problem(415, "unsupported-media-type", "Unsupported media type", error.message);
  if (error instanceof BodyTooLargeError) return problem(413, "request-body-too-large", "Request body too large", error.message);
  if (error instanceof CrossSiteRequestError) return problem(403, "cross-site-request", "Cross-site request", error.message);
  if (error instanceof MalformedBodyError) return problem(400, "invalid-request-body", "Invalid request body", error.message);
  if (error instanceof InvalidInputError) return problem(422, "invalid-request-body", "Invalid request body", error.message, { issues: error.details });
  reportError(error);
  return problem(500, "internal-server-error", "Internal server error");
}

/**
 * Turns a request into an input DTO, sends it to the message bus, and turns the output or the error into a response. It reads the
 * request through the Request of CAITS, which gives the content of the body at each call. The kernel builds it once, for every request:
 * what belongs to one request stays in its methods. A client that leaves stops no handler: a stop is a use case of its own.
 */
export abstract class Controller<Dto extends object, Output> {
  constructor(private readonly bus: MessageBus, protected readonly reportError: ReportError = reportToConsole) {}

  protected abstract toDto(request: Request): Dto | Promise<Dto>;

  protected abstract toResponse(output: Output, request: Request): Response | Promise<Response>;

  /**
   * The response to an error of the request or of the application: that of the first line of the error responses of its context
   * (presentation/error-responses.ts) that answers the error, in their order. Else CAITS answers: a body that is neither JSON nor a form
   * is a 415, a body too large a 413, a form that a browser sends from another site a 403, a body that is not JSON, or not the form that
   * it says, a 400, a body that toDto refuses a 422 with its issues, and any other error is an internal server error. A controller
   * answers its own errors first, then calls super.
   */
  protected toErrorResponse(error: unknown, request: Request): Response | Promise<Response> {
    return answerOf(this, error, request) ?? errorResponseOf(error, this.reportError);
  }

  /** Answers a request of the web: toDto, toResponse and toErrorResponse read it through the Request of CAITS. */
  async handle(received: globalThis.Request): Promise<Response> {
    const request = new Request(received);
    try {
      let output: Output;
      try {
        output = await this.bus.send(await this.toDto(request)) as Output;
      } catch (error) {
        return await this.toErrorResponse(error, request);
      }
      return await this.toResponse(output, request);
    } catch (failure) {
      return errorResponseOf(failure, this.reportError);
    } finally {
      answered(request);
    }
  }
}
