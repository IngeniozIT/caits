import { afterEach, describe, expect, test, vi } from "vitest";
import { GreetCommand, GreetOutput } from "../../../test/project/backend/greetings/command/greet/greet.dto.js";
import { GreetStartController } from "../../../test/project/backend/greetings/command/greet/greet.start.controller.js";
import { GreetTimerController } from "../../../test/project/backend/greetings/command/greet/greet.timer.controller.js";
import { StrangerError } from "../../../test/project/backend/greetings/domain/error/StrangerError.js";
import { Greeted } from "../../../test/project/backend/greetings/domain/event/Greeted.js";
import { Greeter } from "../../../test/project/backend/greetings/domain/port/greeter/Greeter.js";
import { backend } from "../../di/backend.js";
import { Request as KernelRequest } from "../../messaging/Request.js";
import type { Socket } from "../../messaging/upgrades.js";
import { flushPromises } from "../shared/time.js";
import { startPresentationApplication } from "./presentationApplication.js";

// The router that @marko/run writes from the routes of an app gives its runtime to globalThis. The sample project has no routes: here,
// GET /greet gives its request to the controller of greet, as the route of an app does; no route answers another request.
vi.mock("virtual:marko-run/__marko-run__router.js", async () => {
  const { controller } = await import("../../di/backend.js");
  const { GreetHttpController } = await import("../../../test/project/backend/greetings/command/greet/greet.http.controller.js");
  const routes: Record<string, (request: Request) => Promise<Response>> = { "GET /greet": request => controller(GreetHttpController).handle(request) };
  vi.stubGlobal("__marko_run__", { fetch: (request: Request) => routes[`${request.method} ${new URL(request.url).pathname}`]?.(request) });
  return {};
});

afterEach(() => { vi.unstubAllEnvs(); });

const greet = (name: string) => new Request(`http://localhost/greet?name=${name}`);

/** The connection of a request that joined the room: an open socket, which keeps the texts that the rooms write in it. */
function connectionTo(app: ReturnType<typeof startPresentationApplication>, room: string, send?: Socket["send"]) {
  const written: string[] = [];
  const request = new KernelRequest(greet("Ada"));
  app.rooms.join(request, room);
  app.rooms.open(request, { send: send ?? (text => { written.push(text); }), close: () => {} });
  return written;
}

describe("the application of the presentation tests", () => {
  test("builds the backend from the di.ts of the contexts, in the environment that the variable ENVIRONMENT names", () => {
    startPresentationApplication();
    const inTest = backend().get(Greeter).greet("Ada");
    vi.stubEnv("ENVIRONMENT", "dev");
    startPresentationApplication();

    expect([inTest, backend().get(Greeter).greet("Ada")]).toStrictEqual(["Hello, Ada", "Hi, Ada"]);
  });

  test("gives the controllers the fake that the test gives for a dependency, in place of the one that its entry gives", () => {
    const app = startPresentationApplication();
    const fake = { greet: (name: string) => `Yo, ${name}` };

    expect(app.use(Greeter, fake)).toBe(fake);
    expect(backend().get(Greeter).greet("Ada")).toBe("Yo, Ada");
  });

  test("answers a request with its route and its controller, over a message bus that answers what the test says", async () => {
    const app = startPresentationApplication();
    app.messageBus.expect(new GreetCommand("Ada"));
    app.messageBus.replyToTheLast(new GreetOutput("Hi, Ada"));

    const response = await app.fetch(greet("Ada"));

    expect(await response.json()).toStrictEqual({ greeting: "Hi, Ada" });
  });

  test("a controller answers an error with the error responses of its context, as on the server", async () => {
    const app = startPresentationApplication();
    app.messageBus.expect(new GreetCommand("Bob"));
    app.messageBus.failTheLast(new StrangerError("Bob"));

    const response = await app.fetch(greet("Bob"));

    expect([response.status, await response.json()]).toStrictEqual([403, { type: "urn:caits:problem:stranger", title: "Stranger", status: 403, detail: "The greeter does not greet Bob." }]);
    expect(app.reportedErrors).toStrictEqual([]);
  });

  test("a request that no route answers fails, and tells its method and its path", async () => {
    await expect(startPresentationApplication().fetch(new Request("http://localhost/nowhere?page=2", { method: "POST" }))).rejects.toThrow(new Error("No route answers POST /nowhere"));
  });

  test("keeps the errors that the controllers report, and only them", async () => {
    const app = startPresentationApplication();
    const error = new Error("boom");
    app.messageBus.expect(new GreetCommand("Ada"));
    app.messageBus.failTheLast(error);

    await app.fetch(greet("Ada"));

    expect(app.reportedErrors).toStrictEqual([error]);
  });

  test("starts nothing: no start controller and no timer controller sends its DTO until the test runs it", async () => {
    const app = startPresentationApplication();

    await flushPromises();

    expect(() => { app.messageBus.verify(); }).not.toThrow();
    expect(app.reportedErrors).toStrictEqual([]);
  });

  test("runs the start of a start controller, which sends its DTO", async () => {
    const app = startPresentationApplication();
    app.messageBus.expect(new GreetCommand("everyone"));
    app.messageBus.replyToTheLast(new GreetOutput("Hello, everyone"));

    await app.start(GreetStartController);
    app.messageBus.verify();
  });

  test("runs one turn of a timer controller, which sends its DTO, and gives its rhythm", async () => {
    const app = startPresentationApplication();
    app.messageBus.expect(new GreetCommand("world"));
    app.messageBus.replyToTheLast(new GreetOutput("Hello, world"));

    expect(await app.tick(GreetTimerController)).toBe(60_000);
    app.messageBus.verify();
  });

  test("gives an event to the event controllers, which write their messages to the rooms of the application", () => {
    const app = startPresentationApplication();

    app.hear(new Greeted("Ada"));

    expect(app.rooms.received).toStrictEqual([{ room: "greetings", event: "greeted", data: { name: "Ada" } }]);
  });

  test("the rooms keep each message that a room receives, in their order: its room, the name of its event and its data", () => {
    const app = startPresentationApplication();

    app.rooms.to("greetings").emit("greeted", { name: "Ada" });
    app.rooms.to("farewells").emit("left", "Bob");

    expect(app.rooms.received).toStrictEqual([{ room: "greetings", event: "greeted", data: { name: "Ada" } }, { room: "farewells", event: "left", data: "Bob" }]);
  });

  test("the rooms give each message to the connections of its room, as the rooms of the backend do", () => {
    const app = startPresentationApplication();
    const written = connectionTo(app, "greetings");

    app.rooms.to("greetings").emit("greeted", { name: "Ada" });
    app.rooms.to("farewells").emit("left", "Bob");

    expect(written).toStrictEqual(['{"event":"greeted","data":{"name":"Ada"}}']);
  });

  test("the rooms keep the last message of a room too, marked as the one that ends it", () => {
    const app = startPresentationApplication();

    app.rooms.to("greetings").emit("greeted", { name: "Ada" });
    app.rooms.to("greetings").end("left", "Ada");

    expect(app.rooms.received).toStrictEqual([{ room: "greetings", event: "greeted", data: { name: "Ada" } }, { room: "greetings", event: "left", data: "Ada", ends: true }]);
  });

  test("the rooms end a room as the rooms of the backend do: its connections get the last message, then leave it", () => {
    const app = startPresentationApplication();
    const written = connectionTo(app, "greetings");

    app.rooms.to("greetings").end("left", "Ada");
    app.rooms.to("greetings").emit("greeted", { name: "Bob" });

    expect(written).toStrictEqual(['{"event":"left","data":"Ada"}']);
  });

  test("keeps the errors that the rooms report, as a connection that fails to write", () => {
    const app = startPresentationApplication();
    const error = new Error("closed");
    connectionTo(app, "greetings", () => { throw error; });

    app.rooms.to("greetings").emit("greeted", { name: "Ada" });

    expect(app.reportedErrors).toStrictEqual([error]);
  });
});
