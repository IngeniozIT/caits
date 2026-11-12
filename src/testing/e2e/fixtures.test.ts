import { describe, expect, test } from "vitest";
import type { EndToEndServer } from "./endToEndServer.js";
import { endToEndFixtures } from "./fixtures.js";

/** A fixture of Playwright as the runner reads it: its function, or its value, and its options. */
type Fixture = readonly [(...args: never[]) => Promise<void>, object];

/** A server of a worker that records what the fixtures ask of it: the files of each reboot, and its stop. */
function fakeServer(steps: string[]): EndToEndServer {
  return {
    url: "http://127.0.0.1:4321",
    reboot: files => {
      steps.push(`reboot ${JSON.stringify(files)}`);
      return Promise.resolve("/tmp/app-e2e-1");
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
  test("serverEnv is an option of the worker, files an option of each test: a project and a test file give them, empty by default", () => {
    const fixtures = fixturesOf(fakeServer([]));

    expect(fixtures.serverEnv).toEqual([{}, { scope: "worker", option: true }]);
    expect(fixtures.files).toEqual([{}, { option: true }]);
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

  test("before each test, even one that loads no page, the backend boots again with the files of the test: the test gets its data folder", async () => {
    const steps: string[] = [];
    const [run, options] = fixturesOf(fakeServer(steps)).dataDirectory as Fixture;
    const attached: unknown[] = [];

    await (run as DataDirectory)({ server: fakeServer(steps), files: { "notes.json": "[]" } }, folder => {
      steps.push(`test in ${folder}`);
      return Promise.resolve();
    }, { status: "passed", expectedStatus: "passed", attach: (...attachment: unknown[]) => { attached.push(attachment); return Promise.resolve(); } });

    expect([steps, attached, options]).toEqual([['reboot {"notes.json":"[]"}', "test in /tmp/app-e2e-1"], [], { auto: true }]);
  });

  test("a test that fails, but not as it expects to, gets what the server printed during it in its report", async () => {
    const [run] = fixturesOf(fakeServer([])).dataDirectory as Fixture;
    const attachedTo = async (status: string, expectedStatus: string) => {
      const attached: unknown[] = [];
      await (run as DataDirectory)({ server: fakeServer([]), files: {} }, () => Promise.resolve(), { status, expectedStatus, attach: (...attachment: unknown[]) => { attached.push(attachment); return Promise.resolve(); } });
      return attached;
    };

    expect(await attachedTo("failed", "passed")).toEqual([["server", { body: "the server printed this", contentType: "text/plain" }]]);
    expect(await attachedTo("failed", "failed")).toEqual([]);
  });

  test("the pages and the requests of a test reach the server of its worker, once its backend booted", async () => {
    const server = fakeServer([]);
    const baseURL = fixturesOf(server).baseURL as (fixtures: object, use: (url: string) => Promise<void>) => Promise<void>;
    let reached = "";

    await baseURL({ server, dataDirectory: "/tmp/app-e2e-1" }, url => {
      reached = url;
      return Promise.resolve();
    });

    expect(reached).toBe("http://127.0.0.1:4321");
  });
});

/** The fixture of the data folder: its server and the files of the test, the test that uses the folder, and what Playwright says of it. */
type DataDirectory = (
  fixtures: { server: EndToEndServer; files: Record<string, string> },
  use: (folder: string) => Promise<void>,
  testInfo: { status: string; expectedStatus: string; attach: (...attachment: unknown[]) => Promise<void> }
) => Promise<void>;
