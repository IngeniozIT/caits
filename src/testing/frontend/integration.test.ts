import { vi } from "vitest";
import { settled } from "../../state/Loadable.js";
import { request } from "../../state/request.js";
import { GreetingsRequested } from "../../../test/project/frontend/greetings/event/GreetingsRequested.js";
import { GreetingsAsked } from "../../../test/project/frontend/shared/event/GreetingsAsked.js";
import { describe, expect, flushPromises, productionFrontend, test } from "./integration.js";

// A test.di.ts that replaces the gateway of greetings, which the production frontend never reads.
vi.mock("virtual:kernel/frontend-test", async () => {
  const { bind } = await import("../../di/Container.js");
  const { GreetingsGateway } = await import("../../../test/project/frontend/greetings/domain/port/greetings-gateway/GreetingsGateway.js");
  return { bindings: { "/test/project/frontend/greetings/test.di.ts": [bind(GreetingsGateway).toValue({ list: () => Promise.resolve(["Hi, from the test.di.ts"]) })] } };
});

const greetings = ["Hello, Ada"];
const api = () => vi.fn(async (_input: string) => Response.json({ greetings }));

describe("the whole frontend, as in production", () => {
  test("builds the frontend of a context with the real infra implementations, never those of the test.di.ts files: they reach the API with the fetch of the test", async () => {
    const fetch = api();

    await expect(request(productionFrontend(fetch).of("greetings"), new GreetingsRequested(), state => settled(state.greetings))).resolves.toEqual({ status: "loaded", data: greetings });
    expect(fetch).toHaveBeenCalledWith("/api/greetings");
  });

  test("carries an event of shared to each context whose context map hears it, in the same frontend", async () => {
    const frontend = productionFrontend(api());

    frontend.of("shared").events.publish(new GreetingsAsked());
    await flushPromises();

    expect(frontend.of("greetings").store.getState()).toEqual({ greetings: { status: "loaded", data: greetings } });
  });

  test("gives the same frontend of a context each time, and another one to each whole frontend: a test never reads the state of another", () => {
    const frontend = productionFrontend(api());

    expect(frontend.of("greetings")).toBe(frontend.of("greetings"));
    expect(productionFrontend(api()).of("greetings")).not.toBe(frontend.of("greetings"));
  });
});
