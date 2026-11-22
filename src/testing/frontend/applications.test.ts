import type * as Frontend from "virtual:kernel/frontend";
import { afterEach, describe, expect, test, vi } from "vitest";
import { GreetingsGateway } from "../../../test/project/frontend/greetings/domain/port/greetings-gateway/GreetingsGateway.js";
import { GreetingsLoaded } from "../../../test/project/frontend/greetings/event/GreetingsLoaded.js";
import { ListGreetingsQuery } from "../../../test/project/frontend/greetings/query/list-greetings/list-greetings.dto.js";
import type { Container } from "../../di/Container.js";

/** The theme of the page, which the di.ts of shared defines, with another value in the environment of the tests. */
const { Theme } = await vi.hoisted(async () => {
  const { Token } = await import("../../Token.js");
  return { Theme: new Token<string>("Theme") };
});

// The sample project defines no entry in an environment, and no line reads what a handler publishes: shared gets a di.ts with an entry
// of the tests here, greetings a line of its context map that shares GreetingsLoaded, and a store whose line sends a DTO that no handler
// takes. A test that runs them would see their events, or the error that the console reports.
vi.mock("virtual:kernel/frontend", async importOriginal => {
  const original = await importOriginal<typeof Frontend>();
  const { share } = await import("../../messaging/FrontendContextMap.js");
  const { defineStore, on } = await import("../../state/defineStore.js");
  const { GreetingsAsked } = await import("../../../test/project/frontend/shared/event/GreetingsAsked.js");
  const { GreetingsLoaded: Loaded } = await import("../../../test/project/frontend/greetings/event/GreetingsLoaded.js");
  const greetings = "/test/project/frontend/greetings";
  return {
    ...original,
    definitions: {
      ...original.definitions,
      "/test/project/frontend/shared/di.ts": (container: Container) => {
        container.setValue(Theme, "light");
        container.inEnvironment("test", container => { container.setValue(Theme, "dark"); });
      }
    },
    maps: { ...original.maps, [`${greetings}/context-map.ts`]: [share(Loaded, () => [new GreetingsAsked()])] },
    stores: { ...original.stores, [`${greetings}/presentation/store/greetingsStore.ts`]: defineStore({}, [on(Loaded, { send: () => ({}) })]) }
  };
});

afterEach(() => { vi.restoreAllMocks(); });

/**
 * The module reads the modules of the frontend as it loads: each test imports it, so that a module that it cannot read fails the test,
 * not the loading of this file.
 */
const createTestApplication = async () => (await import("./applications.js")).createTestApplication();

const hello = { list: () => Promise.resolve(["Bonjour"]) };

describe("the application of the frontend tests", () => {
  test("builds the frontend from the di.ts of the contexts, in the environment of the tests", async () => {
    const app = await createTestApplication();

    expect(app.get(Theme)).toBe("dark");
  });

  test("reads and replaces a dependency: the handlers use the one that the test gives", async () => {
    const app = await createTestApplication();

    expect(app.use(GreetingsGateway, hello)).toBe(hello);
    expect(app.get(GreetingsGateway)).toBe(hello);
  });

  test("refuses to replace a dependency that the app used already, and says what to do", async () => {
    const app = await createTestApplication();
    app.get(Theme);

    expect(() => app.use(Theme, "blue")).toThrow("Theme is used already, and what the container built keeps it. Replace a dependency at the start of the test, before the app uses it");
  });

  test("sends an input to its handler, and keeps the events that the handler published: no store and no context map hears them", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const app = await createTestApplication();
    app.use(GreetingsGateway, hello);

    await app.send(new ListGreetingsQuery());
    await Promise.resolve();

    expect(app.published).toStrictEqual([new GreetingsLoaded(["Bonjour"])]);
    expect(logged).not.toHaveBeenCalled();
  });

  test("has no network: a dependency that fetches fails, and says which address it asked for", async () => {
    const app = await createTestApplication();

    await expect(app.send(new ListGreetingsQuery())).rejects.toThrow("A test frontend has no network: replace the dependency that asked for /api/greetings");
  });

  test("refuses an input that no handler takes, as the message bus does", async () => {
    const app = await createTestApplication();

    await expect(app.send(new (class Unknown {})())).rejects.toThrow(
      "No handler takes Unknown: write one next to its DTO, in <use-case>.handler.ts, with execute(input: Unknown)"
    );
  });

  test("refuses a dependency that nothing defines, and names it", async () => {
    const { Token } = await import("../../Token.js");
    const app = await createTestApplication();

    expect(() => app.get(new Token<string>("Weather"))).toThrow("Nothing defines Weather");
  });
});
