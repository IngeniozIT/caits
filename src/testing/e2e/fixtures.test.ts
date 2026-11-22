import { describe, expect, test } from "vitest";
import type { EndToEndServer } from "./endToEndServer.js";
import { endToEndFixtures } from "./fixtures.js";

/** A fixture of Playwright as the runner reads it: its function, or its value, and its options. */
type Fixture = readonly [(...args: never[]) => Promise<void>, object];

/** A server of a worker that records what the fixtures ask of it: each reboot, and its stop. */
function fakeServer(steps: string[]): EndToEndServer {
  return {
    url: "http://127.0.0.1:4321",
    reboot: () => {
      steps.push("reboot");
      return Promise.resolve();
    },
    output: () => "the server printed this",
    stop: () => {
      steps.push("stop");
      return Promise.resolve();
    }
  };
}

const fixturesOf = (server: EndToEndServer, started: unknown[] = []): Record<string, unknown> => endToEndFixtures(env => {
  started.push(env);
  return Promise.resolve(server);
});

describe("the fixtures of the end-to-end tests", () => {
  test("serverEnv is an option of the worker: a project gives it, empty by default", () => {
    expect(fixturesOf(fakeServer([])).serverEnv).toEqual([{}, { scope: "worker", option: true }]);
  });

  test("each worker starts a server of its own with the variables of serverEnv, gives it to its tests, then stops it", async () => {
    const steps: string[] = [];
    const started: unknown[] = [];
    const server = fakeServer(steps);
    const [run, options] = fixturesOf(server, started).server as Fixture;

    await (run as (fixtures: object, use: (server: EndToEndServer) => Promise<void>) => Promise<void>)({ serverEnv: { FAKE: "nvidia-smi" } }, given => {
      steps.push(given === server ? "tests" : "another server");
      return Promise.resolve();
    });

    expect([started, steps, options]).toEqual([[{ FAKE: "nvidia-smi" }], ["tests", "stop"], { scope: "worker" }]);
  });

  test("before each test, even one that loads no page, the backend boots again", async () => {
    const steps: string[] = [];
    const [run, options] = fixturesOf(fakeServer(steps)).backend as Fixture;
    const attached: unknown[] = [];

    await (run as Backend)({ server: fakeServer(steps) }, () => {
      steps.push("test");
      return Promise.resolve();
    }, { status: "passed", expectedStatus: "passed", attach: (...attachment: unknown[]) => { attached.push(attachment); return Promise.resolve(); } });

    expect([steps, attached, options]).toEqual([["reboot", "test"], [], { auto: true }]);
  });

  test("a test that fails, but not as it expects to, gets what the server printed during it in its report", async () => {
    const [run] = fixturesOf(fakeServer([])).backend as Fixture;
    const attachedTo = async (status: string, expectedStatus: string) => {
      const attached: unknown[] = [];
      await (run as Backend)({ server: fakeServer([]) }, () => Promise.resolve(), { status, expectedStatus, attach: (...attachment: unknown[]) => { attached.push(attachment); return Promise.resolve(); } });
      return attached;
    };

    expect(await attachedTo("failed", "passed")).toEqual([["server", { body: "the server printed this", contentType: "text/plain" }]]);
    expect(await attachedTo("failed", "failed")).toEqual([]);
  });

  test("the pages and the requests of a test reach the server of its worker, once its backend booted", async () => {
    const server = fakeServer([]);
    const baseURL = fixturesOf(server).baseURL as (fixtures: object, use: (url: string) => Promise<void>) => Promise<void>;
    let reached = "";

    await baseURL({ server, backend: undefined }, url => {
      reached = url;
      return Promise.resolve();
    });

    expect(reached).toBe("http://127.0.0.1:4321");
  });
});

/** The fixture of the backend of a test: its server, the test, and what Playwright says of it. */
type Backend = (
  fixtures: { server: EndToEndServer },
  use: () => Promise<void>,
  testInfo: { status: string; expectedStatus: string; attach: (...attachment: unknown[]) => Promise<void> }
) => Promise<void>;
