import { vi } from "vitest";
import { GreetCommand, GreetOutput } from "../../../test/project/backend/greetings/command/greet/greet.dto.js";
import { presentationScenario, test } from "./presentation.js";

// The router that @marko/run writes from the routes of an app gives its runtime to globalThis. The sample project has no routes: here,
// GET /greet gives its request to the controller of greet, as the route of an app does.
vi.mock("virtual:marko-run/__marko-run__router.js", async () => {
  const { controller } = await import("../../di/backend.js");
  const { GreetHttpController } = await import("../../../test/project/backend/greetings/command/greet/greet.http.controller.js");
  vi.stubGlobal("__marko_run__", { fetch: (request: Request) => controller(GreetHttpController).handle(request) });
  return {};
});

test("gives each test an app with the routes and the controllers of the app, over a fake message bus", async ({ app }) => {
  await presentationScenario(app)
    .givenTheRequest("GET", "/greet?name=Ada")
    .expectItToSend(new GreetCommand("Ada"))
    .givenTheApplicationReplies(new GreetOutput("Hi, Ada"))
    .expectTheResponseToBe(200, { greeting: "Hi, Ada" });
});
