import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { useTempDirectories } from "../shared/tempDirectories.js";
import { flushPromises } from "../shared/time.js";
import { startEndToEndServer, type EndToEndServer } from "./endToEndServer.js";

const newDirectory = useTempDirectories();

/**
 * A build of an app that speaks as the server of CAITS does: it tells its port, answers with the number of boots of its backend and what
 * its environment says, and boots again when the tool asks, but fails to boot when BOOT_FAILS is set. It ends once its channel closes. It
 * sends messages of its own too, before each answer: the tool waits for the answer.
 */
const APP = `import { createServer } from "node:http";
let boots = 0;
const server = createServer((_, response) => {
  response.end(JSON.stringify({ boots, fake: process.env.FAKE ?? null, port: process.env.PORT, environment: process.env.ENVIRONMENT ?? null }));
});
server.listen(0, "127.0.0.1", () => {
  process.send({ note: "listening" });
  process.send({ port: server.address().port });
});
process.on("message", message => {
  process.send({ note: "rebooting" });
  console.log("asked to " + message);
  if (process.env.BOOT_FAILS) process.send({ failed: "a typo in di.ts" });
  else {
    boots += 1;
    process.send({ rebooted: true });
  }
});
process.on("disconnect", () => { server.close(); });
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
const seen = async (server: EndToEndServer) => await (await fetch(server.url)).json() as { boots: number; fake: string | null; port: string; environment: string | null };

describe("the server of the app of a worker of the end-to-end tests", () => {
  test("starts the build of the app on the port that it chooses, in the environment of the tests, with the variables given", async () => {
    vi.stubEnv("ENVIRONMENT", "e2e");
    const server = await started({ root: await projectWith(APP), env: { FAKE: "nvidia-smi", PORT: "3000" } });
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await seen(server)).toEqual({ boots: 0, fake: "nvidia-smi", port: "0", environment: "e2e" });
  });

  test("boots its backend again each time that a test asks, and keeps what the server printed since", async () => {
    const server = await started({ root: await projectWith(APP) });
    await server.reboot();
    await server.reboot();

    expect((await seen(server)).boots).toBe(2);
    expect(server.output()).toBe("asked to reboot\n");
  });

  test("a backend that does not boot fails the reboot, with what the server printed", async () => {
    const server = await started({ root: await projectWith(APP), env: { BOOT_FAILS: "yes" } });

    await expect(server.reboot()).rejects.toThrow(new Error("The backend of the app did not boot: a typo in di.ts\nasked to reboot\n"));
  });

  test("waits for each answer of the server once: a worker that runs many tests keeps no listener of the answers before", async () => {
    const warnings: Error[] = [];
    const warned = (warning: Error) => { warnings.push(warning); };
    process.on("warning", warned);
    try {
      const server = await started({ root: await projectWith(APP) });
      for (const _test of Array.from({ length: 12 })) await server.reboot();
      await flushPromises();
    } finally {
      process.off("warning", warned);
    }

    expect(warnings.map(warning => warning.name)).not.toContain("MaxListenersExceededWarning");
  });

  test("stop closes the channel: the server ends", async () => {
    const server = await startEndToEndServer({ root: await projectWith(APP) });
    await server.reboot();
    await server.stop();
    await expect(fetch(server.url)).rejects.toThrow();
  });

  test("a server that ends as it starts, or as its backend boots again, fails with what it printed", async () => {
    const root = await projectWith('console.error("Cannot find module zod"); process.exit(3);\n');
    await expect(startEndToEndServer({ root })).rejects.toThrow("The server of the app ended as it started, with 3:\nCannot find module zod\n");
    const dying = await startEndToEndServer({ root: await projectWith(APP.replace('console.log("asked to " + message);', "process.exit(4);")) });
    await expect(dying.reboot()).rejects.toThrow("The server of the app ended as its backend booted again, with 4:\n");
    await dying.stop();
  });

  test("runs the build of its build folder, CAITS_OUT_DIR as quality/caits/vite.ts writes it, or dist; one that is missing says how to build it", async () => {
    const server = await started({ root: await projectWith(APP, "node_modules/.caits/check/test-e2e"), outDir: "node_modules/.caits/check/test-e2e" });
    expect((await seen(server)).fake).toBeNull();
    await expect(startEndToEndServer({ root: await newDirectory() })).rejects.toThrow("dist/index.mjs is missing: the end-to-end tests run on the production build. Run them with `npm run test:e2e`, which builds the app first, or run `npm run build` first.");
  });
});
