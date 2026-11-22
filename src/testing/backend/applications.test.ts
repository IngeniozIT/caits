import { afterEach, describe, expect, test, vi } from "vitest";
import { GreetCommand, GreetOutput } from "../../../test/project/backend/greetings/command/greet/greet.dto.js";
import { GreetTimerController } from "../../../test/project/backend/greetings/command/greet/greet.timer.controller.js";
import greetingsMap from "../../../test/project/backend/greetings/context-map.js";
import { Greeted } from "../../../test/project/backend/greetings/domain/event/Greeted.js";
import { Greeter } from "../../../test/project/backend/greetings/domain/port/greeter/Greeter.js";
import { PersonGreeted } from "../../../test/project/backend/shared/domain/event/PersonGreeted.js";
import { DomainEvent } from "../../DomainEvent.js";
import type { Translation } from "../../messaging/ContextMap.js";
import { ReportError } from "../../messaging/ReportError.js";
import { flushPromises } from "../shared/time.js";
import { createTestApplication, createTestBackendApplication } from "./applications.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const failing = (error: Error): Greeter => ({ greet: () => { throw error; } });
const casual: Greeter = { greet: name => `Hey, ${name}` };

/** An event that no handler of the sample project publishes. */
class Waved extends DomainEvent {}

type Shares = Extract<Translation, { kind: "shares" }>;

/** Watches the line of the context map of greetings that shares Greeted as PersonGreeted. */
const sharesGreeted = () => vi.spyOn(greetingsMap.find((line): line is Shares => line.kind === "shares" && line.event === Greeted)!, "events");

describe("the application of the application tests", () => {
  test("builds each context from its di.ts, in the environment that the variable ENVIRONMENT names", async () => {
    await expect(createTestApplication().send(new GreetCommand("Ada"))).resolves.toStrictEqual(new GreetOutput("Hello, Ada"));
    vi.stubEnv("ENVIRONMENT", "dev");
    await expect(createTestApplication().send(new GreetCommand("Ada"))).resolves.toStrictEqual(new GreetOutput("Hi, Ada"));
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

  test("keeps each context alone: its context map shares no event that a handler publishes", async () => {
    const shares = sharesGreeted();
    await createTestApplication().send(new GreetCommand("Ada"));
    expect(shares).not.toHaveBeenCalled();
  });

  test("starts nothing: no timer controller runs a turn", async () => {
    const app = createTestApplication();
    await flushPromises();
    expect(app.published).toStrictEqual([]);
  });

  test("gives what a key stands for: the dependency that the di.ts gives, the same one at each call", () => {
    const app = createTestApplication();
    expect(app.get(Greeter).greet("Ada")).toBe("Hello, Ada");
    expect(app.get(Greeter)).toBe(app.get(Greeter));
  });

  test("uses the dependency that the test gives in place of that of the di.ts, and gives it back to the test", async () => {
    const app = createTestApplication();
    expect(app.use(Greeter, casual)).toBe(casual);
    await expect(app.send(new GreetCommand("Ada"))).resolves.toStrictEqual(new GreetOutput("Hey, Ada"));
  });

  test("refuses to replace a dependency that the app used already", async () => {
    const app = createTestApplication();
    await app.send(new GreetCommand("Ada"));
    expect(() => app.use(Greeter, casual)).toThrow("Greeter is used already");
  });

  test("keeps the errors that the backend reports, as a handler reports one through ReportError", () => {
    const app = createTestApplication();
    const error = new Error("no voice");
    app.get(ReportError)(error);
    expect(app.reportedErrors).toStrictEqual([error]);
  });
});

describe("the application of the tests of the context maps", () => {
  test("builds each context from its di.ts, in the environment that the variable ENVIRONMENT names", async () => {
    await expect(createTestBackendApplication().send(new GreetCommand("Ada"))).resolves.toStrictEqual(new GreetOutput("Hello, Ada"));
    vi.stubEnv("ENVIRONMENT", "dev");
    await expect(createTestBackendApplication().send(new GreetCommand("Ada"))).resolves.toStrictEqual(new GreetOutput("Hi, Ada"));
  });

  test("connects the contexts: the context map of a context shares the event that its handler publishes", async () => {
    const shares = sharesGreeted();
    await createTestBackendApplication().send(new GreetCommand("Ada"));
    expect(shares.mock.calls).toStrictEqual([[new Greeted("Ada")]]);
  });

  test("gives the events of shared that the context maps shared, in their envelope, with predictable ids", async () => {
    const app = createTestBackendApplication();
    await app.send(new GreetCommand("Ada"));
    await app.send(new GreetCommand("Bob"));
    expect(app.published).toStrictEqual([
      { event: new PersonGreeted("Ada"), envelope: { eventId: "evt-1" } },
      { event: new PersonGreeted("Bob"), envelope: { eventId: "evt-2" } }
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

  test("uses the dependency that the test gives in place of that of the di.ts, until the app used that of the di.ts", async () => {
    const app = createTestBackendApplication();
    expect(app.use(Greeter, casual)).toBe(casual);
    await expect(app.send(new GreetCommand("Ada"))).resolves.toStrictEqual(new GreetOutput("Hey, Ada"));
    expect(() => app.use(Greeter, casual)).toThrow("Greeter is used already");
  });

  test("keeps the errors that the backend reports, and only them", async () => {
    const app = createTestBackendApplication();
    const error = new Error("no voice");
    app.use(Greeter, failing(error));
    await app.controller(GreetTimerController).tick();
    expect(app.reportedErrors).toStrictEqual([error]);
  });
});
