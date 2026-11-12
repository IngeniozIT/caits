import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { useTempDirectories } from "../shared/tempDirectories.js";
import { flushPromises } from "../shared/time.js";
import { startEndToEndServer, type EndToEndServer } from "./endToEndServer.js";

const newDirectory = useTempDirectories();

/**
 * A build of an app that speaks as the server of CAITS does: it tells its port, answers with the data folder of its backend and what its
 * environment says, boots again on the folder that comes, and fails to boot on a folder that holds `boot-fails`. It ends once its channel
 * closes. It sends messages of its own too, before each answer: the tool waits for the answer.
 */
const APP = `import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
let folder = process.env.DATA_DIR;
const server = createServer((_, response) => { response.end(JSON.stringify({ folder, fake: process.env.FAKE ?? null, port: process.env.PORT })); });
server.listen(0, "127.0.0.1", () => {
  process.send({ note: "listening" });
  process.send({ port: server.address().port });
});
process.on("message", ({ dataDirectory }) => {
  process.send({ note: "rebooting" });
  console.log("rebooting on " + dataDirectory);
  if (existsSync(join(dataDirectory, "boot-fails"))) process.send({ failed: "a typo in di.ts" });
  else {
    folder = dataDirectory;
    process.send({ rebooted: dataDirectory });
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
afterEach(async () => { await Promise.all(servers.splice(0).map(server => server.stop())); });
const started = async (...options: Parameters<typeof startEndToEndServer>) => {
  const server = await startEndToEndServer(...options);
  servers.push(server);
  return server;
};
/** The data folders of the project that stay in tmp. */
const foldersOf = async (root: string) => (await readdir(tmpdir())).filter(name => name.startsWith(`${basename(root)}-e2e-`));
const seen = async (server: EndToEndServer) => await (await fetch(server.url)).json() as { folder: string; fake: string | null; port: string };

describe("the server of the app of a worker of the end-to-end tests", () => {
  test("starts the build of the app on the port that it chooses, with the environment given", async () => {
    const server = await started({ root: await projectWith(APP), env: { FAKE: "nvidia-smi", PORT: "3000" } });
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await seen(server)).toMatchObject({ fake: "nvidia-smi", port: "0" });
  });

  test("reboots its backend on a new data folder, with the files of the test; the folder of the test before goes", async () => {
    const server = await started({ root: await projectWith(APP) });
    const first = await server.reboot({ "profiles/qwen.yaml": "model: qwen\n" });
    expect(await seen(server)).toEqual({ folder: first, fake: null, port: "0" });
    expect(await readFile(join(first, "profiles/qwen.yaml"), "utf8")).toBe("model: qwen\n");
    expect(server.output()).toBe(`rebooting on ${first}\n`);

    const second = await server.reboot();
    expect([second === first, (await seen(server)).folder, existsSync(first), existsSync(second)]).toEqual([false, second, false, true]);
  });

  test("a backend that does not boot fails the reboot, with what the server printed; its folder goes", async () => {
    const server = await started({ root: await projectWith(APP) });
    const error: unknown = await server.reboot({ "boot-fails": "" }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/^The backend of the app did not boot: a typo in di\.ts\nrebooting on (.+)\n$/);
    const [, folder] = /rebooting on (.+)\n/.exec((error as Error).message) ?? [];
    expect(existsSync(String(folder))).toBe(false);
  });

  test("refuses a file of a test out of its data folder; the folder of the refused test goes", async () => {
    const root = await projectWith(APP);
    const server = await started({ root });
    for (const path of ["../outside.txt", "/etc/outside.txt"]) {
      await expect(server.reboot({ [path]: "" })).rejects.toThrow(`The file ${path} of the test is out of its data folder: give a path in it, as profiles/qwen.yaml.`);
    }
    expect(await foldersOf(root)).toHaveLength(1);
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

  test("a test may remove its data folder: the next reboot and stop go on", async () => {
    const root = await projectWith(APP);
    const server = await startEndToEndServer({ root });
    await rm(await server.reboot(), { recursive: true });
    await rm(await server.reboot(), { recursive: true });
    await server.stop();
    expect(await foldersOf(root)).toEqual([]);
  });

  test("stop closes the channel: the server ends, and its last data folder goes", async () => {
    const server = await startEndToEndServer({ root: await projectWith(APP) });
    const folder = await server.reboot();
    await server.stop();
    expect(existsSync(folder)).toBe(false);
    await expect(fetch(server.url)).rejects.toThrow();
  });

  test("a server that ends as it starts, or as its backend boots again, fails with what it printed; no data folder stays", async () => {
    const root = await projectWith('console.error("Cannot find module zod"); process.exit(3);\n');
    await expect(startEndToEndServer({ root })).rejects.toThrow("The server of the app ended as it started, with 3:\nCannot find module zod\n");
    expect(await foldersOf(root)).toEqual([]);
    const dyingRoot = await projectWith(APP.replace('console.log("rebooting on " + dataDirectory);', "process.exit(4);"));
    const dying = await startEndToEndServer({ root: dyingRoot });
    await expect(dying.reboot()).rejects.toThrow("The server of the app ended as its backend booted again, with 4:\n");
    await dying.stop();
    expect(await foldersOf(dyingRoot)).toEqual([]);
  });

  test("runs the build of its build folder, CAITS_OUT_DIR as quality/caits/vite.ts writes it, or dist; one that is missing says how to build it", async () => {
    const server = await started({ root: await projectWith(APP, "node_modules/.caits/check/test-e2e"), outDir: "node_modules/.caits/check/test-e2e" });
    expect((await seen(server)).fake).toBeNull();
    await expect(startEndToEndServer({ root: await newDirectory() })).rejects.toThrow("dist/index.mjs is missing: the end-to-end tests run on the production build. Run them with `npm run test:e2e`, which builds the app first, or run `npm run build` first.");
  });
});
