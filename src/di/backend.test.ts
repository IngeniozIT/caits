import { afterEach, describe, expect, test, vi } from "vitest";
import { flushPromises } from "../testing/shared/time.js";

/** A fresh backend module, with the controller class of the same fresh modules. */
const fresh = async () => {
  vi.resetModules();
  const { GreetHttpController } = await import("../../test/project/backend/greetings/command/greet/greet.http.controller.js");
  return { ...await import("./backend.js"), GreetHttpController };
};
const greet = (name: string) => new Request(`http://localhost/api/greet?name=${name}`, { method: "POST" });

describe("the backend that serves the routes", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  test("starts on the first request, with the entries of the di.ts of the contexts", async () => {
    const { controller, GreetHttpController } = await fresh();

    expect(await (await controller(GreetHttpController).handle(greet("Ada"))).json()).toEqual({ greeting: "Hello, Ada" });
  });

  test("starts in the environment that the variable ENVIRONMENT names: the entries of the environment replace the others", async () => {
    vi.stubEnv("ENVIRONMENT", "dev");
    const { controller, GreetHttpController } = await fresh();

    expect(await (await controller(GreetHttpController).handle(greet("Ada"))).json()).toEqual({ greeting: "Hi, Ada" });
  });

  test("starts with the options given, as the variables that its container reads, and serves the requests from then on", async () => {
    const { backend, controller, startBackend, GreetHttpController } = await fresh();

    const started = startBackend({ variables: { ENVIRONMENT: "dev" } });

    expect(backend()).toBe(started);
    expect(await (await controller(GreetHttpController).handle(greet("Ada"))).json()).toEqual({ greeting: "Hi, Ada" });
  });

  test("gives a route its controller, which the backend builds once: one controller serves every request", async () => {
    const { backend, controller, GreetHttpController } = await fresh();

    expect(controller(GreetHttpController)).toBe(controller(GreetHttpController));
    expect(controller(GreetHttpController)).toBe(backend().controller(GreetHttpController));
  });

  test("a request that comes while the backend stops gets it, not a new backend that nothing would stop", async () => {
    const { backend, stopBackend, startBackend } = await fresh();
    const first = startBackend();
    let requestsEnd: () => void = () => {};
    const stopping = stopBackend(new Promise<void>(resolve => { requestsEnd = resolve; }));
    expect(backend()).toBe(first);
    requestsEnd();
    await stopping;
    expect(backend()).not.toBe(first);
  });

  test("a backend that starts while another one stops is the one that serves once the stop ends", async () => {
    const { backend, stopBackend, startBackend } = await fresh();
    startBackend();
    const stopping = stopBackend();
    const next = startBackend();

    await stopping;

    expect(backend()).toBe(next);
    await stopBackend();
  });

  test("stops once the requests that the server still serves ended, then starts again on the next use: a new backend, with new instances", async () => {
    const { backend, controller, stopBackend, startBackend, GreetHttpController } = await fresh();
    const first = startBackend();
    const served = controller(GreetHttpController);
    let requestsEnd: () => void = () => {};
    let stopped = false;
    const stopping = stopBackend(new Promise<void>(resolve => { requestsEnd = resolve; })).then(() => { stopped = true; });
    await flushPromises();
    expect(stopped).toBe(false);
    requestsEnd();
    await stopping;
    expect(backend()).not.toBe(first);
    expect(controller(GreetHttpController)).not.toBe(served);
    await stopBackend();
    await stopBackend();
  });

  test("stops once the grace ended, even when a request still runs", async () => {
    const { backend, stopBackend, startBackend } = await fresh();
    const first = startBackend();

    await stopBackend(new Promise(() => {}), AbortSignal.abort());

    expect(backend()).not.toBe(first);
  });
});
