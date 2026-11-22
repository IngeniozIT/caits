import { describe, expect, test, vi } from "vitest";
import { GreetCommand, GreetOutput } from "../../../test/project/backend/greetings/command/greet/greet.dto.js";
import { GreetTimerController } from "../../../test/project/backend/greetings/command/greet/greet.timer.controller.js";
import { Greeted } from "../../../test/project/backend/greetings/domain/event/Greeted.js";
import { Greeter } from "../../../test/project/backend/greetings/domain/port/greeter/Greeter.js";
import { backend } from "../../di/backend.js";
import type { DomainEvent } from "../../DomainEvent.js";
import { ContextEvents } from "../../messaging/ContextEvents.js";
import { RequestEvents } from "../../messaging/RequestEvents.js";
import { startPresentationApplication } from "./presentationApplication.js";

const { Place } = await vi.hoisted(async () => {
  const { Token } = await import("../../Token.js");
  return { Place: new Token<string>() };
});

// The sample project has no test.di.ts: here, greetings and shared have one each, as a project does.
vi.mock("virtual:kernel/backend-test", async () => {
  const { bind } = await import("../../di/Container.js");
  const { Greeter: GreeterPort } = await import("../../../test/project/backend/greetings/domain/port/greeter/Greeter.js");
  return {
    bindings: {
      "/test/project/backend/greetings/test.di.ts": [bind(GreeterPort).toValue({ greet: (name: string) => `Hi ${name}, from the test.di.ts` })],
      "/test/project/backend/shared/test.di.ts": [bind(Place).toValue("the test.di.ts of shared")]
    }
  };
});

// The router that @marko/run writes from the routes of an app gives its runtime to globalThis. The sample project has no routes: here,
// GET /greet gives its request to the controller of greet, as the route of an app does; no route answers another request.
vi.mock("virtual:marko-run/__marko-run__router.js", async () => {
  const { controller } = await import("../../di/backend.js");
  const { GreetHttpController } = await import("../../../test/project/backend/greetings/command/greet/greet.http.controller.js");
  const routes: Record<string, (request: Request) => Promise<Response>> = { "GET /greet": request => controller(GreetHttpController).handle(request) };
  vi.stubGlobal("__marko_run__", { fetch: (request: Request) => routes[`${request.method} ${new URL(request.url).pathname}`]?.(request) });
  return {};
});

const greet = (name: string) => new Request(`http://localhost/greet?name=${name}`);

describe("the application of the presentation tests", () => {
  test("builds each context, and shared, with its test.di.ts over its di.ts: what a handler needs reaches nothing out of the process", () => {
    startPresentationApplication();

    expect([backend().get(Greeter).greet("Ada"), backend().get(Place)]).toEqual(["Hi Ada, from the test.di.ts", "the test.di.ts of shared"]);
  });

  test("answers a request with its route and its controller, over a message bus that answers what the test says", async () => {
    const app = startPresentationApplication();
    app.messageBus.expect(new GreetCommand("Ada"));
    app.messageBus.replyToTheLast(new GreetOutput("Hi, Ada"));

    const response = await app.fetch(greet("Ada"));

    expect(await response.json()).toStrictEqual({ greeting: "Hi, Ada" });
  });

  test("a request that no route answers fails, and tells its method and its path", async () => {
    await expect(startPresentationApplication().fetch(new Request("http://localhost/nowhere?page=2", { method: "POST" }))).rejects.toThrow("No route answers POST /nowhere");
  });

  test("keeps the errors that the controllers report, and only them", async () => {
    const app = startPresentationApplication();
    const error = new Error("boom");
    app.messageBus.expect(new GreetCommand("Ada"));
    app.messageBus.failTheLast(error);

    await app.fetch(greet("Ada"));

    expect(app.reportedErrors).toStrictEqual([error]);
  });

  test("gives the controllers the events that the application publishes, those of their request and those of their context", async () => {
    const app = startPresentationApplication();
    const ofRequest: DomainEvent[] = [];
    const ofContext: DomainEvent[] = [];
    backend().get(RequestEvents).subscribe(event => { ofRequest.push(event); });
    backend().get(ContextEvents).subscribe(event => { ofContext.push(event); });
    app.messageBus.expect(new GreetCommand("Ada"));
    app.messageBus.publishTheLast([new Greeted("Ada")]);
    app.messageBus.replyToTheLast(new GreetOutput("Hi, Ada"));

    await app.fetch(greet("Ada"));

    expect([ofRequest, ofContext]).toStrictEqual([[new Greeted("Ada")], [new Greeted("Ada")]]);
  });

  test("a controller that stops listening hears no more events", async () => {
    const app = startPresentationApplication();
    const heard: DomainEvent[] = [];
    const stop = backend().get(ContextEvents).subscribe(event => { heard.push(event); });
    app.messageBus.expect(new GreetCommand("Ada"));
    app.messageBus.publishTheLast([new Greeted("Ada")]);
    app.messageBus.replyToTheLast(new GreetOutput("Hi, Ada"));

    stop();
    await app.fetch(greet("Ada"));

    expect(heard).toStrictEqual([]);
  });

  test("runs one turn of a timer controller, which sends its DTO, and gives its rhythm", async () => {
    const app = startPresentationApplication();
    app.messageBus.expect(new GreetCommand("world"));
    app.messageBus.replyToTheLast(new GreetOutput("Hello, world"));

    expect(await app.tick(GreetTimerController)).toBe(60_000);
    app.messageBus.verify();
  });
});
