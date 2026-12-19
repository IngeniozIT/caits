import { describe, expect, test, vi } from "vitest";
import { Controller, InvalidInputError, MAX_BODY_SIZE, problem, ProblemResponse } from "./Controller.js";
import { answer, giveAnswers } from "./ErrorResponses.js";
import { whenAnswered, type Request } from "./Request.js";
import { FakeMessageBus } from "../testing/shared/FakeMessageBus.js";
import { flushPromises } from "../testing/shared/time.js";

class Double {
  constructor(readonly value: number) {}
}

class DoublingController extends Controller<Double, number> {
  protected async toDto(request: Request): Promise<Double> {
    const value = await request.content();
    if (typeof value !== "number") throw new InvalidInputError("not a number", { value });
    return new Double(value);
  }

  /** The content of the request, read again: the Request of CAITS gives it at each call. */
  protected async toResponse(output: number, request: Request): Promise<Response> {
    return new Response(`${String(await request.content())} doubled is ${output}`);
  }

  protected override toErrorResponse(error: unknown, request: Request): Response | Promise<Response> {
    if (error instanceof InvalidInputError) return new Response(`refused: ${error.message} ${JSON.stringify(error.details)}`, { status: 422 });
    if (error instanceof RangeError) return new Response(`out of range: ${error.message}`, { status: 400 });
    return super.toErrorResponse(error, request);
  }
}

const ask = (text: string) => new globalThis.Request("http://localhost/", { method: "POST", body: text, headers: { "content-type": "application/json" } });

function doublingOver(bus: FakeMessageBus) {
  const reported: unknown[] = [];
  return { reported, controller: new DoublingController(bus, error => reported.push(error)) };
}

/** A bus that expects the DTO of the request "1", and fails with this error. */
function failingWith(error: Error): FakeMessageBus {
  const bus = new FakeMessageBus();
  bus.expect(new Double(1));
  bus.failTheLast(error);
  return bus;
}

describe("Controller", () => {
  test("gives the bus the DTO made from the request, and turns the output into the response", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Double(21));
    bus.replyToTheLast(42);
    const { controller } = doublingOver(bus);
    const response = await controller.handle(ask("21"));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("21 doubled is 42");
    bus.verify();
  });

  describe("tells that it answered the request, once it has the response", () => {
    /** Writes each step of its answer, and the moment when CAITS knows that it answered. */
    function telling(bus: FakeMessageBus, explain?: (error: unknown) => Response) {
      const steps: string[] = [];
      class TellingController extends DoublingController {
        protected override toDto(request: Request): Promise<Double> {
          whenAnswered(request, () => { steps.push("answered"); });
          return super.toDto(request);
        }

        protected override async toResponse(output: number, request: Request): Promise<Response> {
          await flushPromises();
          steps.push("response");
          return super.toResponse(output, request);
        }

        protected override async toErrorResponse(error: unknown, request: Request): Promise<Response> {
          await flushPromises();
          steps.push("error response");
          return explain ? explain(error) : super.toErrorResponse(error, request);
        }
      }
      return { steps, controller: new TellingController(bus, () => {}) };
    }

    test("the response to the output", async () => {
      const bus = new FakeMessageBus();
      bus.expect(new Double(21));
      bus.replyToTheLast(42);
      const { steps, controller } = telling(bus);
      expect(await (await controller.handle(ask("21"))).text()).toBe("21 doubled is 42");
      expect(steps).toEqual(["response", "answered"]);
    });

    test("the response to an error of the application", async () => {
      const { steps, controller } = telling(failingWith(new RangeError("too big")));
      expect((await controller.handle(ask("1"))).status).toBe(400);
      expect(steps).toEqual(["error response", "answered"]);
    });

    test("the response to a request that cannot become a DTO", async () => {
      const { steps, controller } = telling(new FakeMessageBus());
      expect((await controller.handle(ask('"abc"'))).status).toBe(422);
      expect(steps).toEqual(["error response", "answered"]);
    });

    test("the internal error of a response that it cannot build", async () => {
      const { steps, controller } = telling(failingWith(new Error("disk full")), () => { throw new TypeError("could not explain"); });
      expect((await controller.handle(ask("1"))).status).toBe(500);
      expect(steps).toEqual(["error response", "answered"]);
    });
  });

  test("a request that cannot become a DTO is refused before the bus, and the controller says what that means", async () => {
    const bus = new FakeMessageBus();
    const { controller } = doublingOver(bus);
    const response = await controller.handle(ask('"abc"'));
    expect(response.status).toBe(422);
    expect(await response.text()).toBe('refused: not a number {"value":"abc"}');
    bus.verify();
  });

  test("an error the controller recognises becomes a response", async () => {
    const { controller } = doublingOver(failingWith(new RangeError("too big")));
    const response = await controller.handle(ask("1"));
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("out of range: too big");
  });

  test("an error the controller does not recognise is reported, and answered as an internal server error that tells nothing of it", async () => {
    const { controller, reported } = doublingOver(failingWith(new Error("disk full")));
    const response = await controller.handle(ask("1"));
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(await response.json()).toEqual({ type: "urn:caits:problem:internal-server-error", title: "Internal server error", status: 500 });
    expect(reported).toEqual([new Error("disk full")]);
  });

  describe("the problems of the body", () => {
    class Reading extends Controller<Double, number> {
      protected async toDto(request: Request): Promise<Double> {
        const body = await request.content();
        if (typeof body !== "number") throw new InvalidInputError("Invalid body", [{ message: "Expected a number" }]);
        return new Double(body);
      }
      protected toResponse(output: number): Response { return new Response(String(output)); }
    }
    const controller = new Reading(new FakeMessageBus());

    test("refuses a body that is not JSON", async () => {
      const malformed = await controller.handle(ask("{not json"));
      expect(malformed.status).toBe(400);
      expect(malformed.headers.get("content-type")).toBe("application/problem+json");
      expect(await malformed.json()).toEqual({ type: "urn:caits:problem:invalid-request-body", title: "Invalid request body", status: 400, detail: "Invalid JSON" });
    });

    test("refuses a body that toDto refuses, with its issues", async () => {
      const refused = await controller.handle(ask('"abc"'));
      expect(refused.status).toBe(422);
      expect(refused.headers.get("content-type")).toBe("application/problem+json");
      expect(await refused.json()).toEqual({ type: "urn:caits:problem:invalid-request-body", title: "Invalid request body", status: 422, detail: "Invalid body", issues: [{ message: "Expected a number" }] });
    });

    test("refuses a body that does not say it is JSON or a form", async () => {
      const response = await controller.handle(new globalThis.Request("http://localhost/", { method: "POST", body: "21" }));

      expect(response.status).toBe(415);
      expect(response.headers.get("content-type")).toBe("application/problem+json");
      expect(await response.json()).toEqual({ type: "urn:caits:problem:unsupported-media-type", title: "Unsupported media type", status: 415, detail: "The content type must be application/json, multipart/form-data or application/x-www-form-urlencoded" });
    });

    test("refuses a body larger than 1 MB", async () => {
      const response = await controller.handle(ask(" ".repeat(MAX_BODY_SIZE) + "1"));

      expect(response.status).toBe(413);
      expect(response.headers.get("content-type")).toBe("application/problem+json");
      expect(await response.json()).toEqual({ type: "urn:caits:problem:request-body-too-large", title: "Request body too large", status: 413, detail: "The body is larger than 1048576 bytes" });
    });

    test("refuses a form that a browser sends from another site", async () => {
      class FormReading extends Controller<Double, number> {
        protected async toDto(request: Request): Promise<Double> {
          return new Double(Number((await request.content() as { value: string }).value));
        }
        protected toResponse(output: number): Response { return new Response(String(output)); }
      }
      const form = new URLSearchParams({ value: "21" });
      const response = await new FormReading(new FakeMessageBus()).handle(new globalThis.Request("http://localhost/", { method: "POST", body: form, headers: { "sec-fetch-site": "cross-site" } }));

      expect(response.status).toBe(403);
      expect(response.headers.get("content-type")).toBe("application/problem+json");
      expect(await response.json()).toEqual({ type: "urn:caits:problem:cross-site-request", title: "Cross-site request", status: 403, detail: "A browser sent this form from another site" });
    });
  });

  describe("the error responses of its context", () => {
    class Unwelcome extends Error {}

    test("an error that the controller does not answer gets the response of the first line of its context that answers it, else that of CAITS", async () => {
      const bus = new FakeMessageBus();
      for (const failure of [new TypeError("no double"), new Unwelcome(), new Error("disk full")]) {
        bus.expect(new Double(1));
        bus.failTheLast(failure);
      }
      const { controller, reported } = doublingOver(bus);
      giveAnswers(controller, [
        answer(TypeError, (error, request) => new Response(`${error.message} for ${request?.method}`, { status: 409 })),
        answer(Unwelcome, () => new Response("unwelcome", { status: 403 })),
        answer(Error, () => new Response("any error", { status: 418 }))
      ]);

      const typed = await controller.handle(ask("1"));
      expect([typed.status, await typed.text()]).toEqual([409, "no double for POST"]);
      expect((await controller.handle(ask("1"))).status).toBe(403);
      expect((await controller.handle(ask("1"))).status).toBe(418);
      expect(reported).toEqual([]);
    });

    test("the controller answers first, then the lines of its context, then CAITS: a line answers over CAITS, never over the controller", async () => {
      class Plain extends Controller<Double, number> {
        protected async toDto(request: Request): Promise<Double> { return new Double(Number(await request.content())); }
        protected toResponse(output: number): Response { return new Response(String(output)); }
      }
      const lines = [answer(RangeError, () => new Response("line", { status: 416 })), answer(InvalidInputError, () => new Response("line", { status: 422 }))];
      const { controller } = doublingOver(failingWith(new RangeError("too big")));
      const plain = new Plain(new FakeMessageBus());
      giveAnswers(controller, lines);
      giveAnswers(plain, lines);

      expect((await controller.handle(ask("1"))).status).toBe(400);
      expect(await (await controller.handle(ask('"abc"'))).text()).toBe('refused: not a number {"value":"abc"}');

      const malformed = await plain.handle(ask("{not json"));
      expect([malformed.status, await malformed.text()]).toEqual([422, "line"]);
    });

    test("an error that no line of its context answers gets the response of CAITS, and is reported", async () => {
      const { controller, reported } = doublingOver(failingWith(new Error("disk full")));
      giveAnswers(controller, [answer(Unwelcome, () => new Response("unwelcome", { status: 403 }))]);

      const response = await controller.handle(ask("1"));

      expect([response.status, await response.json()]).toEqual([500, { type: "urn:caits:problem:internal-server-error", title: "Internal server error", status: 500 }]);
      expect(reported).toEqual([new Error("disk full")]);
    });
  });

  test("a controller that answers an error itself can report it, as CAITS reports the errors that it does not know", async () => {
    class ReportingController extends DoublingController {
      protected override toErrorResponse(error: unknown): Response {
        this.reportError(error);
        return new Response(null, { status: 502 });
      }
    }
    const reported: unknown[] = [];
    const response = await new ReportingController(failingWith(new Error("upstream")), error => reported.push(error)).handle(ask("1"));
    expect([response.status, reported]).toEqual([502, [new Error("upstream")]]);
  });

  test("an error is reported to the console unless the controller is told where", async () => {
    const written: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((error: unknown) => { written.push(error); });
    try {
      class Plain extends Controller<Double, number> {
        protected toDto(): Double { return new Double(1); }
        protected toResponse(output: number): Response { return new Response(String(output)); }
      }
      expect((await new Plain(failingWith(new Error("disk full"))).handle(ask("1"))).status).toBe(500);
    } finally { spy.mockRestore(); }
    expect(written).toEqual([new Error("disk full")]);
  });

  test("a problem is an RFC 9457 response: type, title, status, and a detail when there is one", async () => {
    const response = problem(404, "not-found", "Not found", "Nothing here.", { issues: [1] });
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(await response.json()).toEqual({ type: "urn:caits:problem:not-found", title: "Not found", status: 404, detail: "Nothing here.", issues: [1] });
    expect(await problem(500, "x", "X").json()).toEqual({ type: "urn:caits:problem:x", title: "X", status: 500 });
  });

  test("a problem also gives the problem itself, without a read of its body, as an event controller writes it in a room", () => {
    const response = problem(404, "not-found", "Not found", "Nothing here.", { issues: [1] });
    expect(response).toBeInstanceOf(ProblemResponse);
    expect(response.problem).toEqual({ type: "urn:caits:problem:not-found", title: "Not found", status: 404, detail: "Nothing here.", issues: [1] });
    expect(response.bodyUsed).toBe(false);
  });

  test("a failure while building the response is not mistaken for a failure of the application: it is reported and answered as an internal error", async () => {
    const asked: unknown[] = [];
    const reported: unknown[] = [];
    class Clumsy extends Controller<Double, number> {
      protected toDto(): Double { return new Double(1); }
      protected toResponse(): Response { throw new RangeError("could not write the response"); }
      protected override toErrorResponse(error: unknown): Response { asked.push(error); return new Response("handled", { status: 400 }); }
    }
    const bus = new FakeMessageBus();
    bus.expect(new Double(1));
    bus.replyToTheLast(2);
    const response = await new Clumsy(bus, error => reported.push(error)).handle(ask("1"));
    expect(response.status).toBe(500);
    expect(asked).toEqual([]);
    expect(reported).toEqual([new RangeError("could not write the response")]);
  });

  test("a failure while explaining an error is reported and answered too: a controller never throws", async () => {
    const reported: unknown[] = [];
    class Clumsy extends Controller<Double, number> {
      protected toDto(): Double { return new Double(1); }
      protected toResponse(): Response { return new Response(); }
      protected override toErrorResponse(): Response { throw new TypeError("could not explain"); }
    }
    const response = await new Clumsy(failingWith(new Error("disk full")), error => reported.push(error)).handle(ask("1"));
    expect(response.status).toBe(500);
    expect(reported).toEqual([new TypeError("could not explain")]);
  });
});
