import { describe, expect, test } from "vitest";
import type { EndToEndServer } from "./endToEndServer.js";
import { endToEndFixtures } from "./fixtures.js";

/** A fixture of Playwright as the runner reads it: its function, or its value, and its options. */
type Fixture = readonly [(...args: never[]) => Promise<void>, object];

/**
 * A server of a worker that records what the fixtures ask of it: the start of each test, with its variables, the work before each boot,
 * the end of each test, which gives the error of the boot that the test says, and its stop.
 */
function fakeServer(steps: string[], notBooted?: Error): EndToEndServer {
  return {
    url: "http://127.0.0.1:4321",
    startTest: env => {
      steps.push(`start ${JSON.stringify(env)}`);
      return Promise.resolve();
    },
    beforeBoot: async work => {
      steps.push("before boot");
      await work();
    },
    endTest: () => {
      steps.push("end");
      return Promise.resolve(notBooted);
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

/** What Playwright says of a test: its status, the status that it expects, and what goes with its report. */
const testInfo = (status = "passed", expectedStatus = "passed") => {
  const attached: unknown[] = [];
  return { attached, status, expectedStatus, attach: (...attachment: unknown[]) => { attached.push(attachment); return Promise.resolve(); } };
};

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

  test("backendEnv is an option of the test: a project gives it, empty by default", () => {
    expect(fixturesOf(fakeServer([])).backendEnv).toEqual([{}, { option: true }]);
  });

  test("each test, even one that loads no page, starts on the server with the variables of backendEnv, and ends there once it ran", async () => {
    const steps: string[] = [];
    const [run, options] = fixturesOf(fakeServer(steps)).backend as Fixture;
    const info = testInfo();

    await (run as Backend)({ server: fakeServer(steps), backendEnv: { DATA_DIRECTORY: "tmp/e2e/1" } }, () => {
      steps.push("test");
      return Promise.resolve();
    }, info);

    expect([steps, info.attached, options]).toEqual([['start {"DATA_DIRECTORY":"tmp/e2e/1"}', "test", "end"], [], { auto: true }]);
  });

  test("a test whose backend did not boot fails with the error of the boot, and gets what the server printed in its report", async () => {
    const notBooted = new Error("The backend of the test did not boot: a typo in di.ts");
    const [run] = fixturesOf(fakeServer([])).backend as Fixture;
    const info = testInfo();

    await expect((run as Backend)({ server: fakeServer([], notBooted), backendEnv: {} }, () => Promise.resolve(), info)).rejects.toBe(notBooted);

    expect(info.attached).toEqual([["server", { body: "the server printed this", contentType: "text/plain" }]]);
  });

  test("a test that fails, but not as it expects to, gets what the server printed during it in its report", async () => {
    const [run] = fixturesOf(fakeServer([])).backend as Fixture;
    const attachedTo = async (status: string, expectedStatus: string) => {
      const info = testInfo(status, expectedStatus);
      await (run as Backend)({ server: fakeServer([]), backendEnv: {} }, () => Promise.resolve(), info);
      return info.attached;
    };

    expect(await attachedTo("failed", "passed")).toEqual([["server", { body: "the server printed this", contentType: "text/plain" }]]);
    expect(await attachedTo("failed", "failed")).toEqual([]);
  });

  test("beforeBoot runs the work of the test before its boot, on the server of its worker", async () => {
    const steps: string[] = [];
    const beforeBoot = fixturesOf(fakeServer(steps)).beforeBoot as (fixtures: object, use: (beforeBoot: (work: () => Promise<void>) => Promise<void>) => Promise<void>) => Promise<void>;

    await beforeBoot({ server: fakeServer(steps), backend: undefined }, given => given(() => {
      steps.push("work");
      return Promise.resolve();
    }));

    expect(steps).toEqual(["before boot", "work"]);
  });

  test("the pages and the requests of a test reach the server of its worker, once the test started there", async () => {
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

/** The fixture of the backend of a test: its server and its variables, the test, and what Playwright says of it. */
type Backend = (
  fixtures: { server: EndToEndServer; backendEnv: Readonly<Record<string, string>> },
  use: () => Promise<void>,
  testInfo: { status: string; expectedStatus: string; attach: (...attachment: unknown[]) => Promise<void> }
) => Promise<void>;
