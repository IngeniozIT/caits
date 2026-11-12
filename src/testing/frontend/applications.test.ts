import { describe, expect, test, vi } from "vitest";
import { GreetingsGateway } from "../../../test/project/frontend/greetings/domain/port/greetings-gateway/GreetingsGateway.js";
import { GreetingsLoaded } from "../../../test/project/frontend/greetings/event/GreetingsLoaded.js";
import { ListGreetingsQuery } from "../../../test/project/frontend/greetings/query/list-greetings/list-greetings.dto.js";
import { Token } from "../../Token.js";

/** The theme of the page, which the test.di.ts of shared and of welcome each bind; and a clock, which only the one of welcome binds. */
const { Theme, Clock, clock } = await vi.hoisted(async () => {
  const { Token: TokenOf } = await import("../../Token.js");
  return { Theme: new TokenOf<string>("Theme"), Clock: new TokenOf<{ now(): number }>("Clock"), clock: { now: () => 0 } };
});

// The sample project has no test.di.ts: shared and welcome get one here, as the plugin of the kernel finds them. Greetings has none.
vi.mock("virtual:kernel/frontend-test", async () => {
  const { bind } = await import("../../di/Container.js");
  return {
    bindings: {
      "/test/project/frontend/shared/test.di.ts": [bind(Theme).toValue("dark")],
      "/test/project/frontend/welcome/test.di.ts": [bind(Theme).toValue("light"), bind(Clock).toValue(clock)]
    }
  };
});

/**
 * The module reads the test.di.ts of the contexts as it loads: each test imports it, so that a test.di.ts that it cannot read fails the
 * test, not the loading of this file.
 */
const createTestApplication = async () => (await import("./applications.js")).createTestApplication();

describe("the application of the frontend tests", () => {
  test("reads a dependency that only the test.di.ts of a context binds", async () => {
    const app = await createTestApplication();

    expect(app.get(Clock)).toBe(clock);
  });

  test("reads and replaces a dependency of a context that has no test.di.ts", async () => {
    const app = await createTestApplication();
    const gateway = { list: () => Promise.resolve(["Bonjour"]) };

    expect(app.use(GreetingsGateway, gateway)).toBe(gateway);
    expect(app.get(GreetingsGateway)).toBe(gateway);
  });

  test("sends an input to the context whose handler takes it, and keeps the events that the handler published", async () => {
    const app = await createTestApplication();
    app.use(GreetingsGateway, { list: () => Promise.resolve(["Bonjour"]) });

    await app.send(new ListGreetingsQuery());

    expect(app.published).toStrictEqual([new GreetingsLoaded(["Bonjour"])]);
  });

  test("has no network: a dependency that fetches fails, and says which address it asked for", async () => {
    const app = await createTestApplication();

    await expect(app.send(new ListGreetingsQuery())).rejects.toThrow("A test frontend has no network: replace the dependency that asked for /api/greetings");
  });

  test("refuses an input that no handler takes, as the message bus does", async () => {
    const app = await createTestApplication();

    expect(() => app.send(new (class Unknown {})())).toThrow(
      "No handler takes Unknown: write one next to its DTO, in <use-case>.handler.ts, with execute(input: Unknown)"
    );
  });

  test("refuses to read a dependency that several contexts bind, and names them", async () => {
    const app = await createTestApplication();

    expect(() => app.get(Theme)).toThrow("The contexts shared, welcome each build their own Theme");
  });

  test("refuses a dependency that no context binds, and names it", async () => {
    const app = await createTestApplication();
    const Weather = new Token<string>("Weather");

    expect(() => app.get(Weather)).toThrow("No context binds Weather");
    expect(() => app.use(Weather, "sunny")).toThrow("No context binds Weather");
  });
});
