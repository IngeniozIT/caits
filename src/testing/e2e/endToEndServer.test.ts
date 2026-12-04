import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { useTempDirectories } from "../shared/tempDirectories.js";
import { flushPromises } from "../shared/time.js";
import { startEndToEndServer, type EndToEndServer } from "./endToEndServer.js";

const newDirectory = useTempDirectories();

/** The server of CAITS, which the build of a test imports. */
const SERVE = pathToFileURL(join(import.meta.dirname, "../../server/serve.js")).href;

/**
 * A build of an app on the server of CAITS, which answers the end-to-end tests, as that of `npm start`, with a backend of its own: it
 * prints each boot and each stop, reads at its boot the file that DATA_FILE names, if one does, and fails to boot when BOOT_FAILS is set.
 * Each request gets the number of the boots, the variables of the last boot, the data that it read, and what the environment of the server
 * says.
 */
const APP = `import { readFileSync } from "node:fs";
import { answerTheEndToEndTests, serve, stopOnSignalsAndErrors } from ${JSON.stringify(SERVE)};
let boots = 0;
let variables = {};
let data = null;
const served = await serve({
  port: 0,
  bootAtFirstRequest: true,
  boot: given => {
    boots += 1;
    console.log("boot " + boots);
    if (given.BOOT_FAILS) throw new Error("a typo in di.ts");
    variables = given;
    data = given.DATA_FILE ? readFileSync(given.DATA_FILE, "utf8") : null;
    return async () => { console.log("stop " + boots); };
  },
  handle: (_, response) => {
    response.end(JSON.stringify({ boots, variables, data, fake: process.env.FAKE ?? null, port: process.env.PORT, environment: process.env.ENVIRONMENT ?? null }));
  },
  reportError: error => { console.error(String(error)); }
});
stopOnSignalsAndErrors(served.close);
answerTheEndToEndTests(served);
`;

/** A project whose build, in its build folder, is this code. */
async function projectWith(code: string, outDir = "dist"): Promise<string> {
  const root = await newDirectory();
  await mkdir(join(root, outDir), { recursive: true });
  await writeFile(join(root, outDir, "index.mjs"), code);
  return root;
}

const servers: EndToEndServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.stop()));
  vi.unstubAllEnvs();
});
const started = async (...options: Parameters<typeof startEndToEndServer>) => {
  const server = await startEndToEndServer(...options);
  servers.push(server);
  return server;
};
type Seen = { boots: number; variables: Record<string, string>; data: string | null; fake: string | null; port: string; environment: string | null };
const seen = async (server: EndToEndServer) => await (await fetch(server.url)).json() as Seen;

describe("the server of the app of a worker of the end-to-end tests", () => {
  test("starts the build of the app on the port that it chooses, in the environment of the tests, with the variables given", async () => {
    vi.stubEnv("ENVIRONMENT", "e2e");
    const server = await started({ root: await projectWith(APP), env: { FAKE: "nvidia-smi", PORT: "3000" } });
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await seen(server)).toMatchObject({ fake: "nvidia-smi", port: "0", environment: "e2e" });
  });

  test("the backend of each test boots at its first request, with the variables of the test; at its end, the server stops it", async () => {
    const server = await started({ root: await projectWith(APP) });

    await server.startTest({ DATA_DIRECTORY: "tmp/e2e/1" });
    expect(server.output()).toBe("");
    expect(await seen(server)).toMatchObject({ boots: 1, variables: { DATA_DIRECTORY: "tmp/e2e/1" } });
    expect(await server.endTest()).toBeUndefined();
    expect(server.output()).toBe("boot 1\nstop 1\n");

    await server.startTest({ DATA_DIRECTORY: "tmp/e2e/2" });
    expect(server.output()).toBe("");
    expect(await seen(server)).toMatchObject({ boots: 2, variables: { DATA_DIRECTORY: "tmp/e2e/2" } });
    expect(await server.endTest()).toBeUndefined();
    expect(server.output()).toBe("boot 2\nstop 2\n");
  });

  test("a test that sends no request boots no backend", async () => {
    const server = await started({ root: await projectWith(APP) });

    await server.startTest({});
    expect(await server.endTest()).toBeUndefined();
    expect(server.output()).toBe("");
    await server.startTest({});

    expect((await seen(server)).boots).toBe(1);
  });

  test("a backend that does not boot gives its error at the end of the test, and what the server printed has it", async () => {
    const server = await started({ root: await projectWith(APP) });
    await server.startTest({ BOOT_FAILS: "yes" });

    expect((await fetch(server.url)).status).toBe(500);
    expect(await server.endTest()).toEqual(new Error("The backend of the test did not boot: a typo in di.ts"));
    expect(server.output()).toBe("boot 1\nError: a typo in di.ts\n");
  });

  test("beforeBoot runs the work before the backend of the test boots: the backend reads the data that the work wrote", async () => {
    const server = await started({ root: await projectWith(APP) });
    const file = join(await newDirectory(), "data.json");
    await server.startTest({ DATA_FILE: file });

    await server.beforeBoot(() => writeFile(file, "the data of the test"));

    expect(await seen(server)).toMatchObject({ boots: 1, data: "the data of the test" });
  });

  test("two works at once: each gets the answer to its own message, and the boot waits for both", async () => {
    const server = await started({ root: await projectWith(APP) });
    const folder = await newDirectory();
    await server.startTest({ DATA_FILE: join(folder, "data.json") });

    await Promise.all([
      server.beforeBoot(() => writeFile(join(folder, "first.json"), "first")),
      server.beforeBoot(() => writeFile(join(folder, "data.json"), "second"))
    ]);

    expect(await seen(server)).toMatchObject({ boots: 1, data: "second" });
  });

  test("beforeBoot throws, and runs nothing, once the first request of the test came", async () => {
    const server = await started({ root: await projectWith(APP) });
    await server.startTest({});
    await seen(server);
    let ran = false;
    const work = () => { ran = true; return Promise.resolve(); };

    await expect(server.beforeBoot(work)).rejects.toThrow(new Error("The backend of the test booted already: its first request came. A test runs beforeBoot before its first request, a page or a request of `request`."));
    expect(ran).toBe(false);
  });

  test("a work that fails fails beforeBoot, and the boot waits for it no more", async () => {
    const server = await started({ root: await projectWith(APP) });
    await server.startTest({});

    await expect(server.beforeBoot(() => Promise.reject(new Error("a full disk")))).rejects.toThrow("a full disk");
    expect((await seen(server)).boots).toBe(1);
  });

  test("a work during which the server ends: beforeBoot ends, without a word", async () => {
    const server = await startEndToEndServer({ root: await projectWith(APP) });
    await server.startTest({});

    await server.beforeBoot(() => server.stop());
    await expect(fetch(server.url)).rejects.toThrow();
  });

  test("waits for each answer of the server once: a worker that runs many tests keeps no listener of the answers before", async () => {
    const warnings: Error[] = [];
    const warned = (warning: Error) => { warnings.push(warning); };
    process.on("warning", warned);
    try {
      const server = await started({ root: await projectWith(APP) });
      for (const _test of Array.from({ length: 12 })) {
        await server.startTest({});
        await server.endTest();
      }
      await flushPromises();
    } finally {
      process.off("warning", warned);
    }

    expect(warnings.map(warning => warning.name)).not.toContain("MaxListenersExceededWarning");
  });

  test("stop closes the channel: the server ends", async () => {
    const server = await startEndToEndServer({ root: await projectWith(APP) });
    await server.startTest({});
    await server.stop();
    await expect(fetch(server.url)).rejects.toThrow();
  });

  test("a server that ends as it starts fails with what it printed", async () => {
    const root = await projectWith('console.error("Cannot find module zod"); process.exit(3);\n');
    await expect(startEndToEndServer({ root })).rejects.toThrow("The server of the app ended as it started, with 3:\nCannot find module zod\n");
  });

  test("a server that ends as it answers a test fails with what it printed", async () => {
    const dying = await startEndToEndServer({ root: await projectWith('process.send({ port: 1 }); process.on("message", () => { process.exit(4); });\n') });
    await expect(dying.startTest({})).rejects.toThrow("The server of the app ended as the test started, with 4:\n");
    await dying.stop();
  });

  test.for<[string, (server: EndToEndServer) => Promise<unknown>]>([
    ["as the test started", server => server.startTest({})],
    ["as the test wrote its data", server => server.beforeBoot(() => Promise.resolve())],
    ["as the test ended", server => server.endTest()]
  ])("a server that ended before a step of a test fails it, with what it printed: %s", async ([doing, step]) => {
    const server = await startEndToEndServer({ root: await projectWith('process.send({ port: 1 }, () => { process.exit(5); });\n') });
    await server.stop();

    await expect(step(server)).rejects.toThrow(`The server of the app ended ${doing}, with 5:\n`);
  });

  test("runs the build of its build folder, CAITS_OUT_DIR as quality/caits/vite.ts writes it, or dist", async () => {
    const server = await started({ root: await projectWith(APP, "node_modules/.caits/check/test-e2e"), outDir: "node_modules/.caits/check/test-e2e" });
    expect((await seen(server)).fake).toBeNull();
  });

  test("a build that is missing says how to build it", async () => {
    await expect(startEndToEndServer({ root: await newDirectory() })).rejects.toThrow("dist/index.mjs is missing: the end-to-end tests run on the production build. Run them with `npm run test:e2e`, which builds the app first, or run `npm run build` first.");
  });
});
