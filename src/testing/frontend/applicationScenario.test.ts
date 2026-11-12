import { GreetingsGateway } from "../../../test/project/frontend/greetings/domain/port/greetings-gateway/GreetingsGateway.js";
import { GreetingsLoaded } from "../../../test/project/frontend/greetings/event/GreetingsLoaded.js";
import { ListGreetingsQuery } from "../../../test/project/frontend/greetings/query/list-greetings/list-greetings.dto.js";
import { applicationScenario, describe, expect, test } from "./application.js";

/** A gateway that answers each call with the next of these lists of greetings. */
const answering = (...lists: string[][]) => ({ list: () => Promise.resolve(lists.shift() ?? []) });

describe("an application scenario of the frontend", () => {
  test("sends its DTO when the test awaits it, and passes when the handler published each event it expects", async ({ app }) => {
    app.use(GreetingsGateway, answering(["Bonjour"]));

    await applicationScenario(app).givenTheDto(new ListGreetingsQuery()).expectItToPublish(new GreetingsLoaded(["Bonjour"]));

    expect(app.published).toStrictEqual([new GreetingsLoaded(["Bonjour"])]);
  });

  test("fails when the handler did not publish an event it expects, and says that it read the published events", async ({ app }) => {
    app.use(GreetingsGateway, answering(["Bonjour"]));

    const scenario = applicationScenario(app).givenTheDto(new ListGreetingsQuery()).expectItToPublish(new GreetingsLoaded(["Hola"]));

    await expect(scenario).rejects.toThrow("the published events");
  });

  test("reads only the events that its DTO made the handler publish, not those of an input sent before", async ({ app }) => {
    app.use(GreetingsGateway, answering(["Bonjour"], ["Hola"]));
    await app.send(new ListGreetingsQuery());

    const scenario = applicationScenario(app).givenTheDto(new ListGreetingsQuery()).expectItToPublish(new GreetingsLoaded(["Bonjour"]));

    await expect(scenario).rejects.toThrow("the published events");
  });
});
