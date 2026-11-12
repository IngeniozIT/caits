import { describe, expect, test, vi } from "vitest";
import { GreetCommand, GreetOutput } from "../../../test/project/backend/greetings/command/greet/greet.dto.js";
import { GreetTimerController } from "../../../test/project/backend/greetings/command/greet/greet.timer.controller.js";
import { Greeted } from "../../../test/project/backend/greetings/domain/event/Greeted.js";
import { Greeter } from "../../../test/project/backend/greetings/domain/port/greeter/Greeter.js";
import { PersonGreeted } from "../../../test/project/backend/shared/domain/event/PersonGreeted.js";
import { DomainEvent } from "../../DomainEvent.js";
import { ReportError } from "../../messaging/ReportError.js";
import { createTestApplication, createTestBackendApplication } from "./applications.js";

// The sample project has no test.di.ts: here, greetings has one, which replaces its Greeter with a Fake, as a project does.
vi.mock("virtual:kernel/backend-test", async () => {
  const { bind } = await import("../../di/Container.js");
  const { Greeter } = await import("../../../test/project/backend/greetings/domain/port/greeter/Greeter.js");
  return { bindings: { "/test/project/backend/greetings/test.di.ts": [bind(Greeter).toValue({ greet: (name: string) => `Hi ${name}, from the test.di.ts` })] } };
});

const failing = (error: Error): Greeter => ({ greet: () => { throw error; } });

/** An event that no handler of the sample project publishes. */
class Waved extends DomainEvent {}

describe("the application of the application tests", () => {
  test("builds each context with its test.di.ts over its di.ts", async () => {
    await expect(createTestApplication().send(new GreetCommand("Ada"))).resolves.toStrictEqual(new GreetOutput("Hi Ada, from the test.di.ts"));
  });

  test("gives the events that the handlers published, in the order they published them", async () => {
    const app = createTestApplication();
    await app.send(new GreetCommand("Ada"));
    await app.send(new GreetCommand("Bob"));
    expect(app.published).toStrictEqual([new Greeted("Ada"), new Greeted("Bob")]);
  });

  test("gives the events of one type that the handlers published, and only them", async () => {
    const app = createTestApplication();
    await app.send(new GreetCommand("Ada"));
    expect([app.publishedOf(Greeted), app.publishedOf(Waved)]).toStrictEqual([[new Greeted("Ada")], []]);
  });

  test("keeps the errors that the backend reports, as a handler reports one through ReportError", () => {
    const app = createTestApplication();
    const error = new Error("no voice");
    app.get(ReportError)(error);
    expect(app.reportedErrors).toStrictEqual([error]);
  });
});

describe("the application of the tests of the context maps", () => {
  test("builds each context with its test.di.ts over its di.ts", async () => {
    await expect(createTestBackendApplication().send(new GreetCommand("Ada"))).resolves.toStrictEqual(new GreetOutput("Hi Ada, from the test.di.ts"));
  });

  test("gives the events of shared that the context maps shared, in their envelope, with predictable ids", async () => {
    const app = createTestBackendApplication();
    await app.send(new GreetCommand("Ada"));
    await app.send(new GreetCommand("Bob"));
    expect(app.published).toStrictEqual([
      { event: new PersonGreeted("Ada"), envelope: { eventId: "evt-1", correlationId: "system" } },
      { event: new PersonGreeted("Bob"), envelope: { eventId: "evt-2", correlationId: "system" } }
    ]);
  });

  test("gives the names of the events of shared that the context maps shared", async () => {
    const app = createTestBackendApplication();
    await app.send(new GreetCommand("Ada"));
    expect(app.publishedNames()).toStrictEqual(["PersonGreeted"]);
  });

  test("gives the events of shared of one type, and only them", async () => {
    const app = createTestBackendApplication();
    app.publish(new Waved());
    await app.send(new GreetCommand("Ada"));
    expect(app.publishedOf(PersonGreeted)).toStrictEqual([new PersonGreeted("Ada")]);
  });

  test("keeps the errors that the backend reports, and only them", async () => {
    const app = createTestBackendApplication();
    const error = new Error("no voice");
    app.use(Greeter, failing(error));
    await app.controller(GreetTimerController).tick();
    expect(app.reportedErrors).toStrictEqual([error]);
  });
});
