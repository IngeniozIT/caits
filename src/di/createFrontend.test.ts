import { describe, expect, test } from "vitest";
import type { EventPublisher } from "../messaging/EventPublisher.js";
import { share, when } from "../messaging/FrontendContextMap.js";
import { defineStore, on } from "../state/defineStore.js";
import { Token } from "../Token.js";
import type { Container } from "./Container.js";
import { createFrontend } from "./createFrontend.js";
import type { FrontendModules } from "./discoverFrontends.js";
import type { Fetcher } from "./Fetcher.js";

class Ping {
  constructor(readonly text: string) {}
}
class Asked {
  constructor(readonly text: string) {}
}
class Answered {
  constructor(readonly text: string) {}
}
class Told {
  constructor(readonly text: string) {}
}
class Heard {
  constructor(readonly text: string) {}
}
interface Echo { say(text: string): string }
const Echo = new Token<Echo>("Echo");
const Greeting = new Token<string>("Greeting");

class LoudEcho implements Echo {
  constructor(private readonly fetcher: Fetcher) {}
  say(text: string): string { void this.fetcher(`/echo/${text}`); return text.toUpperCase(); }
}

const built: unknown[] = [];

class PingHandler {
  constructor(private readonly echo: Echo, private readonly events: EventPublisher<Answered>) { built.push(this); }
  execute(ping: Ping): void { this.events.publish(new Answered(this.echo.say(ping.text))); }
}

const echoes = defineStore<string[]>([], [
  on(Asked, { send: (_state, event) => new Ping(event.text) }),
  on(Answered, { reduce: (state, event) => [...state, event.text] })
]);
const heard = defineStore<string[]>([], [on(Heard, { reduce: (state, event) => [...state, event.text] })]);

const withEcho = (container: Container) => { container.setAlias(Echo, LoudEcho); };
const modules: FrontendModules = {
  definitions: [["/frontend/echo/di.ts", withEcho], ["/frontend/alerts/di.ts", () => {}]],
  contexts: {
    echo: { useCases: [{ input: Ping, handler: PingHandler }], store: echoes, map: [share(Answered, event => [new Told(event.text)])] },
    alerts: { useCases: [], store: heard, map: [when(Told, event => [new Heard(event.text)])] },
    page: { useCases: [], map: [] }
  }
};
const quiet: Fetcher = () => Promise.resolve(new Response());
const inTests = { fetch: quiet, variables: { ENVIRONMENT: "test" } };

/** The store of a context that has one. */
function storeOf(page: ReturnType<typeof createFrontend>, name: string) {
  const { store } = page.frontendOf(name);
  if (!store) throw new Error(`the context ${name} has a store`);
  return store;
}

describe("the frontend of a page", () => {
  test("gives the views of a context the event bus of the page and the store of the context, none for a context without a store", () => {
    const page = createFrontend(modules, inTests);

    expect(page.frontendOf("echo")).toStrictEqual({ events: page.events, store: storeOf(page, "echo") });
    expect(page.frontendOf("page")).toStrictEqual({ events: page.events, store: undefined });
  });

  test("an event of a view goes through the store, the message bus and the handler, and the answer comes back to the store", () => {
    const page = createFrontend(modules, inTests);

    page.events.publish(new Asked("hi"));

    expect(storeOf(page, "echo").getState()).toEqual(["HI"]);
  });

  test("the lines of the context maps turn an event of the bus into the events that they give, on the same bus: the store of another context reads them", () => {
    const page = createFrontend(modules, inTests);
    const published: object[] = [];
    page.events.subscribe(event => { published.push(event); });

    page.events.publish(new Answered("hi"));

    expect(published).toEqual([new Answered("hi"), new Told("hi"), new Heard("hi")]);
    expect(storeOf(page, "alerts").getState()).toEqual(["hi"]);
  });

  test("the dependencies of its di.ts reach the API with the fetch it is given", () => {
    const asked: string[] = [];
    const fetch: Fetcher = input => { asked.push(input); return quiet(input); };
    createFrontend(modules, { ...inTests, fetch }).events.publish(new Asked("hi"));
    expect(asked).toEqual(["/echo/hi"]);
  });

  test("the handlers publish on the event bus of the page", async () => {
    const page = createFrontend(modules, inTests);
    const published: object[] = [];
    page.events.subscribe(event => { published.push(event); });

    await page.bus.send(new Ping("hi"));

    expect(published[0]).toEqual(new Answered("HI"));
  });

  test("builds a handler at its first DTO, then keeps it for the page", async () => {
    const page = createFrontend(modules, inTests);
    built.length = 0;

    await page.bus.send(new Ping("a"));
    await page.bus.send(new Ping("b"));

    expect(built).toHaveLength(1);
  });

  test("each page has a container and an event bus of its own", () => {
    const first = createFrontend(modules, inTests);
    const second = createFrontend(modules, inTests);

    first.events.publish(new Asked("hi"));

    expect(storeOf(second, "echo").getState()).toEqual([]);
  });

  test("the di.ts of each context defines its entries in the container of the page, in their order: one di.ts reads what another defined before it", () => {
    const page = createFrontend({ ...modules, definitions: [
      ["/frontend/shared/di.ts", container => { container.setValue(Greeting, "Hello"); }],
      ["/frontend/echo/di.ts", container => { container.setLazy(Echo, c => ({ say: text => `${c.get(Greeting)}, ${text}` })); }]
    ] }, inTests);

    expect(page.container.get(Echo).say("Ada")).toBe("Hello, Ada");
  });

  test("a di.ts defines the entries of an environment in inEnvironment: those of the environment of the page hold", () => {
    const page = (environment: string) => createFrontend({ ...modules, definitions: [["/frontend/shared/di.ts", container => {
      container.setValue(Greeting, "Hello");
      container.inEnvironment("test", container => { container.setValue(Greeting, "Hi"); });
    }]] }, { fetch: quiet, variables: { ENVIRONMENT: environment } });

    expect([page("test").container.get(Greeting), page("prod").container.get(Greeting)]).toEqual(["Hi", "Hello"]);
  });

  test("a di.ts reads ENVIRONMENT and the variables whose name starts with CAITS_PUBLIC_, as the page gives them", () => {
    const page = createFrontend(modules, { fetch: quiet, variables: { ENVIRONMENT: "test", CAITS_PUBLIC_API_URL: "https://api.test" } });

    expect([page.container.env("ENVIRONMENT"), page.container.env("CAITS_PUBLIC_API_URL")]).toEqual(["test", "https://api.test"]);
    expect([page.container.optionalEnv("CAITS_PUBLIC_API_URL"), page.container.optionalEnv("CAITS_PUBLIC_STATS_ID")]).toEqual(["https://api.test", undefined]);
  });

  test("starts in an environment: without the variable ENVIRONMENT, it refuses to start, and says where the variable comes from", () => {
    expect(() => createFrontend(modules, { fetch: quiet, variables: {} }))
      .toThrow("The frontend starts in an environment, but the variable ENVIRONMENT is not set: the page gives it with the variables of the server, and the tests read .infra/test.env.");
  });

  test("refuses a context that it does not have", () => {
    expect(() => createFrontend(modules, inTests).frontendOf("ghost")).toThrow("No frontend context is named ghost");
  });

  test("a handler that needs a dependency that nothing defines fails at its first DTO, not when the page starts", async () => {
    const page = createFrontend({ ...modules, definitions: [] }, inTests);

    await expect(page.bus.send(new Ping("hi"))).rejects.toThrow("Nothing defines PingHandler → Echo");
  });

  test("refuses a key that two di.ts define, and names both files", () => {
    expect(() => createFrontend({ ...modules, definitions: [["/frontend/echo/di.ts", withEcho], ["/frontend/alerts/di.ts", withEcho]] }, inTests))
      .toThrow("Echo is defined by /frontend/echo/di.ts and by /frontend/alerts/di.ts");
  });

  test("a di.ts that reads another variable is refused, even when it is set: it stays in the backend, and the error says how to read it", () => {
    const page = createFrontend(modules, { fetch: quiet, variables: { ENVIRONMENT: "test", API_KEY: "secret" } });

    const refusal = "The frontend reads only ENVIRONMENT and the variables whose name starts with CAITS_PUBLIC_, which the page sends to every visitor: API_KEY stays in the backend. Read it in a di.ts of the backend, or name it CAITS_PUBLIC_API_KEY if every visitor may read it.";

    expect(() => page.container.env("API_KEY")).toThrow(refusal);
    expect(() => page.container.optionalEnv("API_KEY")).toThrow(refusal);
  });

  test("a public variable that the page does not give is refused, as in the backend", () => {
    expect(() => createFrontend(modules, inTests).container.env("CAITS_PUBLIC_API_URL")).toThrow("The variable CAITS_PUBLIC_API_URL is not set");
  });
});
