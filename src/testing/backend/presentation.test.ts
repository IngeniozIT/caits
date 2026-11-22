import { vi } from "vitest";
import { GreetCommand, GreetOutput } from "../../../test/project/backend/greetings/command/greet/greet.dto.js";
import { Greeted } from "../../../test/project/backend/greetings/domain/event/Greeted.js";
import { Controller } from "../../messaging/Controller.js";
import type { MessageBus } from "../../messaging/MessageBus.js";
import type { ReportError } from "../../messaging/ReportError.js";
import type { Request as KernelRequest } from "../../messaging/Request.js";
import type { Rooms } from "../../messaging/Rooms.js";
import { SocketController, type SocketMessage } from "../../messaging/SocketController.js";
import { presentationScenario, test } from "./presentation.js";

/** Joins the room of the greetings, then streams: the greeting of its handler first, then each message of the room. */
class FollowGreetingsHttpController extends Controller<GreetCommand, GreetOutput> {
  constructor(bus: MessageBus, private readonly rooms: Rooms, reportError?: ReportError) {
    super(bus, reportError);
  }
  protected toDto(request: KernelRequest): GreetCommand {
    this.rooms.join(request, "greetings");
    return new GreetCommand(new URL(request.url).searchParams.get("name") ?? "");
  }
  protected toResponse(output: GreetOutput, request: KernelRequest): Response { return this.rooms.stream(request, { event: "greeting", data: output.greeting }); }
}

/** Joins the room of the greetings, and writes the greeting of its opening in the socket. */
class GreetingsSocketController extends SocketController<GreetCommand, GreetOutput> {
  protected toDto(request: KernelRequest): GreetCommand {
    this.rooms.join(request, "greetings");
    return new GreetCommand(new URL(request.url).searchParams.get("name") ?? "");
  }
  protected toOutputMessage(output: GreetOutput): SocketMessage { return { event: "greeting", data: output.greeting }; }
}

// The router that @marko/run writes from the routes of an app gives its runtime to globalThis. The sample project has no routes: here,
// each path gives its request to a controller, which the backend builds, as the route of an app does.
vi.mock("virtual:marko-run/__marko-run__router.js", async () => {
  const { controller } = await import("../../di/backend.js");
  const { GreetHttpController } = await import("../../../test/project/backend/greetings/command/greet/greet.http.controller.js");
  const routes: Record<string, (request: Request) => Promise<Response>> = {
    "/greet": request => controller(GreetHttpController).handle(request),
    "/greetings": request => controller(FollowGreetingsHttpController).handle(request),
    "/greetings/socket": request => controller(GreetingsSocketController).handle(request)
  };
  vi.stubGlobal("__marko_run__", { fetch: (request: Request) => routes[new URL(request.url).pathname]?.(request) });
  return {};
});

test("gives each test an app with the routes and the controllers of the app, over a fake message bus", async ({ app }) => {
  await presentationScenario(app)
    .givenTheRequest("GET", "/greet?name=Ada")
    .expectItToSend(new GreetCommand("Ada"))
    .givenTheApplicationReplies(new GreetOutput("Hi, Ada"))
    .expectTheResponseToBe(200, { greeting: "Hi, Ada" });
});

test("gives each test an app whose event controllers write their messages to rooms that the test reads", ({ app }) => {
  presentationScenario(app)
    .givenTheEvent(new Greeted("Ada"))
    .expectTheRoomToReceive("greetings", { event: "greeted", data: { name: "Ada" } });
});

test("gives each test an app whose rooms write their messages in the stream of a controller that joined them", async ({ app }) => {
  await presentationScenario(app)
    .givenTheRequest("GET", "/greetings?name=Ada")
    .expectItToSend(new GreetCommand("Ada"))
    .givenTheApplicationReplies(new GreetOutput("Hi, Ada"))
    .givenTheRoomReceives("greetings", "greeted", { name: "Bob" })
    .expectTheStreamToStartWith(200, [{ event: "greeting", data: "Hi, Ada" }, { event: "greeted", data: { name: "Bob" } }]);
});

test("gives each test an app whose rooms write their messages in the socket of a controller that joined them", async ({ app }) => {
  await presentationScenario(app)
    .givenTheSocket("/greetings/socket?name=Ada")
    .expectItToSend(new GreetCommand("Ada"))
    .givenTheApplicationReplies(new GreetOutput("Hi, Ada"))
    .givenTheRoomReceives("greetings", "greeted", { name: "Bob" })
    .expectTheSocketToReceive({ event: "greeting", data: "Hi, Ada" }, { event: "greeted", data: { name: "Bob" } });
});
