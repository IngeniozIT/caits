import { afterEach, describe, expect, test, vi } from "vitest";
import { GreetingsRequested } from "../../test/project/frontend/greetings/event/GreetingsRequested.js";
import { GreetingsAsked } from "../../test/project/frontend/shared/event/GreetingsAsked.js";
import { WelcomeShown } from "../../test/project/frontend/welcome/event/WelcomeShown.js";
import { settled } from "../state/Loadable.js";
import { request } from "../state/request.js";
import { discoveredFrontends } from "./discoveredFrontends.js";
import { frontendOf, frontendsOn, type Frontends } from "./frontend.js";
import { flushPromises } from "../testing/shared/time.js";

afterEach(() => { vi.unstubAllGlobals(); });

const greetings = ["Hello, Ada"];
const api = () => vi.fn(async (_input: string) => Response.json({ greetings }));
/** A $global as the router gives it to a page: the variables of the environment that the frontend reads. */
const page = (more: object = {}) => ({ caitsVariables: { ENVIRONMENT: "test" }, ...more });
const listed = ($global: object) => request(frontendOf($global, "greetings"), new GreetingsRequested(), state => settled(state.greetings));

describe("the frontend of a context, for the views of one $global", () => {
  test("is built the first time a view asks, then kept on that $global: one per request on the server, one per page in the browser", () => {
    const $global = page();
    const other = page();
    expect(frontendOf($global, "greetings")).toBe(frontendOf($global, "greetings"));
    expect(frontendOf(other, "greetings")).not.toBe(frontendOf($global, "greetings"));
  });

  test("the contexts of one $global share the event bus of its page", () => {
    const $global = page();
    expect(frontendOf($global, "welcome").events).toBe(frontendOf($global, "greetings").events);
    expect(frontendOf(page(), "welcome").events).not.toBe(frontendOf($global, "greetings").events);
  });

  test("on the server, reaches the API with the fetch of the request", async () => {
    const fetch = api();

    expect(await listed(page({ fetch }))).toEqual({ status: "loaded", data: greetings });
    expect(fetch).toHaveBeenCalledWith("/api/greetings");
  });

  test("in the browser, where $global has no fetch, reaches the API with the fetch of the browser", async () => {
    const fetch = api();
    vi.stubGlobal("fetch", fetch);

    expect(await listed(page())).toEqual({ status: "loaded", data: greetings });
    expect(fetch).toHaveBeenCalledWith("/api/greetings", undefined);
  });

  test("reads the variables that the page holds: a $global without them gives no ENVIRONMENT, and the frontend refuses to start", () => {
    expect(() => frontendOf({}, "greetings")).toThrow("The frontend starts in an environment, but the variable ENVIRONMENT is not set");
  });

  test("a frontend already on $global is the one the views get", () => {
    const $global = {};
    const prepared = { events: { publish: () => undefined }, store: { getState: () => ({ greetings: { status: "idle" } }), subscribe: () => () => undefined, subscriberCount: () => 0 } } as const;
    frontendsOn($global).set("greetings", prepared);
    expect(frontendOf($global, "greetings")).toBe(prepared);
  });

  test("every frontend context gives its frontend", () => {
    for (const name of Object.keys(discoveredFrontends.contexts)) expect(() => frontendOf(page(), name as keyof Frontends)).not.toThrow();
  });

  test("an unknown context is refused", () => {
    expect(() => frontendOf(page(), "nowhere" as "greetings")).toThrow("No frontend context is named nowhere");
  });

  test("the context shared has no store: its frontend is the event bus of the page", () => {
    const $global = page();
    expect(frontendOf($global, "shared")).toEqual({ events: frontendOf($global, "greetings").events, store: undefined });
  });
});

describe("the context maps, on the event bus of a page", () => {
  test("an event of shared reaches each context whose context map hears it, as an event of that context: its store reads it", async () => {
    const fetch = api();
    const $global = page({ fetch });

    frontendOf($global, "shared").events.publish(new GreetingsAsked());
    await flushPromises();

    expect(fetch).toHaveBeenCalledWith("/api/greetings");
    expect(frontendOf($global, "greetings").store.getState()).toEqual({ greetings: { status: "loaded", data: greetings } });
  });

  test("a context map shares an event of its context: the contexts whose context map hears it read it, on the same page only", async () => {
    const fetch = api();
    const $global = page({ fetch });
    const other = page({ fetch: api() });
    frontendOf(other, "greetings");

    frontendOf($global, "welcome").events.publish(new WelcomeShown());
    await flushPromises();

    expect(fetch).toHaveBeenCalledWith("/api/greetings");
    expect(frontendOf($global, "greetings").store.getState()).toEqual({ greetings: { status: "loaded", data: greetings } });
    expect(frontendOf(other, "greetings").store.getState()).toEqual({ greetings: { status: "idle" } });
  });
});
