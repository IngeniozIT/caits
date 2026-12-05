import { GreetCommand, GreetOutput } from "../../../test/project/backend/greetings/command/greet/greet.dto.js";
import { Greeted } from "../../../test/project/backend/greetings/domain/event/Greeted.js";
import { Greeter } from "../../../test/project/backend/greetings/domain/port/greeter/Greeter.js";
import { applicationScenario, describe, expect, test, type TestApplication } from "./application.js";

/** The Greeter of an app whose handler publishes its event, then fails. */
const voiceless = (app: TestApplication) => app.use(Greeter, { greet: () => { throw new Error("no voice"); } });

describe("the scenario of an application test", () => {
  test("passes when the handler gives the output that the test expects, and checks no event when the test names none", async ({ app }) => {
    await applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectTheOutputToBe(new GreetOutput("Hello, Ada"));
  });

  test("an output other than the test expects fails it", async ({ app }) => {
    await expect(applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectTheOutputToBe(new GreetOutput("Bye, Ada"))).rejects.toThrow("expected");
  });

  test("a handler that fails fails a test that expects an output, with its error", async ({ app }) => {
    voiceless(app);
    await expect(applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectTheOutputToBe(new GreetOutput("Hello, Ada"))).rejects.toThrow("no voice");
  });

  test("passes when the handler publishes the events that the test expects", async ({ app }) => {
    await applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectItToPublish(new Greeted("Ada")).expectTheOutputToBe(new GreetOutput("Hello, Ada"));
  });

  test("an event other than the test expects fails it, and names the published events", async ({ app }) => {
    const scenario = applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectItToPublish(new Greeted("Bob"));
    await expect(scenario.expectTheOutputToBe(new GreetOutput("Hello, Ada"))).rejects.toThrow("the published events");
  });

  test("an event fails a test that expects the handler to publish nothing", async ({ app }) => {
    const scenario = applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectItToPublishNothing();
    await expect(scenario.expectTheOutputToBe(new GreetOutput("Hello, Ada"))).rejects.toThrow("the published events");
  });

  test("checks only the events of its own DTO, not those that the app published before", async ({ app }) => {
    await app.send(new GreetCommand("Bob"));
    await applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectItToPublish(new Greeted("Ada")).expectTheOutputToBe(new GreetOutput("Hello, Ada"));
  });

  test("runs the use case when the test awaits it, and passes when the handler publishes the events that the test expects", async ({ app }) => {
    await applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectItToPublish(new Greeted("Ada"));

    expect(app.published).toStrictEqual([new Greeted("Ada")]);
  });

  test("an event other than the test expects fails the scenario that the test awaits", async ({ app }) => {
    const scenario = applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectItToPublish(new Greeted("Bob"));
    await expect(scenario).rejects.toThrow("the published events");
  });

  test("a handler that fails fails the scenario that the test awaits, with its error", async ({ app }) => {
    voiceless(app);
    const scenario = applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectItToPublish(new Greeted("Ada"));
    await expect(scenario).rejects.toThrow("no voice");
  });

  test("passes when the handler fails with the error that the test expects, after the events that it expects", async ({ app }) => {
    voiceless(app);
    await applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectItToPublish(new Greeted("Ada")).expectTheErrorToBe(new Error("no voice"));
  });

  test("an error other than the test expects fails it", async ({ app }) => {
    voiceless(app);
    await expect(applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectTheErrorToBe(new Error("mute"))).rejects.toThrow("expected");
  });

  test("checks the events of a handler that fails too", async ({ app }) => {
    voiceless(app);
    const scenario = applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectItToPublishNothing();
    await expect(scenario.expectTheErrorToBe(new Error("no voice"))).rejects.toThrow("the published events");
  });

  test("a handler that gives an output fails a test that expects an error, and tells the output", async ({ app }) => {
    await expect(applicationScenario(app).givenTheDto(new GreetCommand("Ada")).expectTheErrorToBe(new Error("no voice")))
      .rejects.toThrow(new Error('The message bus gave an output instead of an error: {"greeting":"Hello, Ada"}'));
  });
});
