import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, promises, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Plugin, ResolvedConfig, ViteDevServer } from "vite";
import { afterEach, describe, expect, test, vi } from "vitest";
import { kernel, testVariables, wholeRouteTypes } from "./vite.js";

/** @marko/run writes the file as fs.promises.writeFile, which it reads at each call. */
const writeFile = (file: string, text: string) => promises.writeFile(file, text);

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function newFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "caits-route-types-"));
  folders.push(folder);
  mkdirSync(join(folder, ".marko-run"));
  return folder;
}

describe("kernel: what the development server watches", () => {
  test("not the reports of the checks, nor the output of the tests, given by a plugin: the configuration has no server", () => {
    const watch = kernel().find(plugin => plugin.name === "kernel-watch") as Plugin;

    expect((watch.config as () => unknown)()).toEqual({ server: { watch: { ignored: ["**/reports/**", "**/tmp/tests/**"] } } });
  });
});

describe("kernel: the files that @marko/run generates", () => {
  test("have no source map, after the transforms of the other plugins: they are not on the disk, where Vite would look for their source", () => {
    const generated = kernel().find(plugin => plugin.name === "kernel-generated-files") as Plugin;
    const transform = generated.transform as (code: string, id: string) => unknown;

    expect(generated.enforce).toBe("post");
    expect(transform("export {};", "/project/__marko-run__router.js")).toEqual({ code: "export {};", map: { mappings: "" } });
    expect(transform("export {};", "C:\\project\\__marko-run__middleware.js")).toEqual({ code: "export {};", map: { mappings: "" } });
    expect(transform("export {};", "/project/src/routes/router.js")).toBeUndefined();
    expect(transform("export {};", "/project/__marko-run__router.js/other.js")).toBeUndefined();
    expect(transform("export {};", "/project/__marko-run__router.js?v=1")).toBeUndefined();
  });
});

describe("wholeRouteTypes", () => {
  test("writes the types of the routes in a file of their own, which then takes the name of the file: the file is never empty", async () => {
    wholeRouteTypes();
    const types = join(newFolder(), ".marko-run/routes.d.ts");
    writeFileSync(types, "the types before");
    const before = statSync(types).ino;

    await writeFile(types, "the types after");

    expect(readFileSync(types, "utf8")).toBe("the types after");
    expect(statSync(types).ino).not.toBe(before);
    expect(readdirSync(join(types, ".."))).toEqual(["routes.d.ts"]);
  });

  test("writes the other files as node:fs does, in place", async () => {
    wholeRouteTypes();
    const other = join(newFolder(), ".marko-run/other.d.ts");
    writeFileSync(other, "before");
    const before = statSync(other).ino;

    await writeFile(other, "after");

    expect(readFileSync(other, "utf8")).toBe("after");
    expect(statSync(other).ino).toBe(before);
  });

  test("is a plugin of Vite, which the configuration of a project lists", () => {
    expect(wholeRouteTypes()).toEqual({ name: "caits-whole-route-types" });
  });
});

describe("testVariables", () => {
  const start = process.cwd();
  afterEach(() => {
    process.chdir(start);
    vi.unstubAllEnvs();
  });

  /** A project whose .infra/test.env holds this text: the tests run in its folder. */
  function runInAProjectWith(testEnv: string): void {
    const folder = mkdtempSync(join(tmpdir(), "caits-test-variables-"));
    folders.push(folder);
    mkdirSync(join(folder, ".infra"));
    writeFileSync(join(folder, ".infra/test.env"), testEnv);
    process.chdir(folder);
  }

  test("gives the variables of the .infra/test.env of the project: the environment of the backend of each test, and those of the app", () => {
    runInAProjectWith("ENVIRONMENT=test\nCAITS_SAMPLE_GREETING=hello\nMUTATION_CONCURRENCY=\n");
    vi.stubEnv("ENVIRONMENT", "");

    expect(testVariables()).toEqual({ ENVIRONMENT: "test", CAITS_SAMPLE_GREETING: "hello" });
  });

  test("a variable of the terminal wins over the file", () => {
    runInAProjectWith("ENVIRONMENT=test\nCAITS_SAMPLE_GREETING=hello\n");
    vi.stubEnv("ENVIRONMENT", "dev");

    expect(testVariables()).toEqual({ CAITS_SAMPLE_GREETING: "hello" });
  });
});

describe("the contexts, while the server runs (dev server, Vitest in watch mode)", () => {
  const ROOT = "/project";
  const DISCOVERED = "/project/node_modules/@ingenioz-it/caits/src/di/discovered.ts";
  const TEST_APPLICATIONS = "/project/node_modules/@ingenioz-it/caits/src/testing/frontend/applications.ts";

  /** A server whose environments loaded the module of the backend, and that of the test.di.ts files: each module, with the files that import it. */
  function serverWithTheContexts() {
    const watcher = new EventEmitter();
    const changed: string[] = [];
    watcher.on("change", (file: string) => changed.push(file));
    const invalidated: string[] = [];
    const loaded: Record<string, string[]> = { "\0virtual:kernel/backend": [DISCOVERED], "\0virtual:kernel/frontend-test": [TEST_APPLICATIONS] };
    const moduleGraph = {
      getModuleById: (id: string) => loaded[id] && { id, importers: new Set([...loaded[id].map(file => ({ file })), { file: null }]) },
      invalidateModule: (module: { id: string }) => { invalidated.push(module.id); }
    };
    const server = { watcher, environments: { ssr: { moduleGraph }, client: { moduleGraph: { getModuleById: () => undefined } } } };
    const contexts = kernel().find(plugin => plugin.name === "kernel-contexts") as Plugin;
    (contexts.configResolved as (config: ResolvedConfig) => void)({ root: ROOT } as ResolvedConfig);
    (contexts.configureServer as (server: ViteDevServer) => void)(server as unknown as ViteDevServer);
    return { watcher, changed, invalidated };
  }

  test.for([
    ["a handler comes", "add", "/project/src/backend/notes/query/count-notes/count-notes.handler.ts"],
    ["a controller goes", "unlink", "/project/src/backend/notes/query/count-notes/count-notes.http.controller.ts"],
    ["the di.ts of a new context comes", "add", "/project/src/backend/notes/di.ts"],
    ["the context map of a context comes", "add", "/project/src/backend/notes/context-map.ts"]
  ])("when %s, Vite finds the files again, and Vitest runs again the tests that use them", ([, event, file]) => {
    const { watcher, changed, invalidated } = serverWithTheContexts();

    watcher.emit(event, file);

    expect(invalidated).toEqual(["\0virtual:kernel/backend"]);
    expect(changed).toEqual([DISCOVERED]);
  });

  test("the test.di.ts of a frontend context changes the module of the test.di.ts files only", () => {
    const { watcher, changed, invalidated } = serverWithTheContexts();

    watcher.emit("add", "/project/src/frontend/notes/test.di.ts");

    expect(invalidated).toEqual(["\0virtual:kernel/frontend-test"]);
    expect(changed).toEqual([TEST_APPLICATIONS]);
  });

  test("a module that no environment loaded yet finds the files when it loads: nothing to do", () => {
    const { watcher, changed, invalidated } = serverWithTheContexts();

    watcher.emit("add", "/project/src/frontend/notes/presentation/store/NotesStore.ts");

    expect(invalidated).toEqual([]);
    expect(changed).toEqual([]);
  });

  test.for([
    ["a file that no module finds", "/project/src/backend/notes/domain/entity/Note.ts"],
    ["a DTO, which its handler imports", "/project/src/backend/notes/command/add-note/add-note.dto.ts"],
    ["a handler out of a use case", "/project/src/backend/notes/infra/count-notes/count-notes.handler.ts"],
    ["a context map out of a context", "/project/src/backend/context-map.ts"],
    ["a file out of the source folder", "/project/test/backend/notes/di.ts"],
    ["a file of another project", "/other/src/backend/notes/di.ts"]
  ])("changes nothing when %s comes", ([, file]) => {
    const { watcher, changed, invalidated } = serverWithTheContexts();

    watcher.emit("add", file);

    expect(invalidated).toEqual([]);
    expect(changed).toEqual([]);
  });

  test("changes nothing when a file changes: Vite and Vitest follow the files that they loaded", () => {
    const { watcher, changed, invalidated } = serverWithTheContexts();

    watcher.emit("change", "/project/src/backend/notes/di.ts");

    expect(invalidated).toEqual([]);
    expect(changed).toEqual(["/project/src/backend/notes/di.ts"]);
  });
});

describe("the shortcuts of the contexts shared", () => {
  test("#shared leads to the backend context shared, and #frontend-shared to the frontend context shared, from every file", () => {
    const contexts = kernel().find(plugin => plugin.name === "kernel-contexts") as Plugin;
    const { resolve } = (contexts.config as () => { resolve: { alias: { find: RegExp; replacement: string }[] } })();
    const lead = (specifier: string) => resolve.alias.filter(({ find }) => find.test(specifier)).map(({ find, replacement }) => specifier.replace(find, replacement));

    expect(lead("#shared/domain/value-object/Money.js")).toEqual(["/src/backend/shared/domain/value-object/Money.js"]);
    expect(lead("#frontend-shared/presentation/component/badge/Badge.marko")).toEqual(["/src/frontend/shared/presentation/component/badge/Badge.marko"]);
    expect(lead("#context/domain/entity/Note.js")).toEqual([]);
  });
});
