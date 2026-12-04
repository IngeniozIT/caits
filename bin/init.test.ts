import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { defaultsVersions, EXAMPLE_SOURCE, init, install, missingPackages, otherVersions, SOURCE, SUGGESTED, update, updatePackage, VERSION } from "./init.js";

type PackageJson = {
  name: string; private: boolean; type: string; scripts: Record<string, string>; dependencies: Record<string, string>; devDependencies: Record<string, string>;
  overrides: Record<string, string>; allowScripts: Record<string, boolean>;
};

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function newFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "caits-init-"));
  folders.push(folder);
  return folder;
}

const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");
const write = (root: string, path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=CAITS", "-c", "user.email=caits@example.com", ...args], { cwd, stdio: "ignore" });
const packageOf = (root: string) => JSON.parse(read(root, "package.json")) as PackageJson;
/** An example with a page, an end-to-end test, its packages, and a file that stays in its repository. */
function newExample(page = "<h1>Example</h1>"): string {
  const example = newFolder();
  write(example, "src/routes/_frontend/+page.marko", page);
  write(example, "test/e2e/example.spec.ts", "// the example\n");
  write(example, "package.json", JSON.stringify({ name: "caits-example", dependencies: { "a-font": "^1.0.0" }, devDependencies: { "a-tool": "^2.0.0" } }));
  write(example, "README.md", "# The example\n");
  return example;
}

const DEFAULTS = [".gitattributes", "architecture.mjs","eslint.js", "imports.mjs", "marko-modules.d.ts", "playwright.ts", "stryker.mjs", "tsconfig.json", "tsconfig.mutation.json", "vite.ts"].map(file => `quality/caits/${file}`);

describe("init", () => {
  /** The files of the project that init writes in a new project, the code aside. */
  const PROJECT_FILES = [
    ".gitignore", ".infra/.env.example", ".infra/dev.env", ".infra/e2e.env", ".infra/prod.env", ".infra/test.env", ".nvmrc", "AGENTS.md", "quality/architecture.mjs",
    "quality/eslint.config.js", "quality/imports.mjs", "quality/playwright.config.ts", "quality/stryker.config.mjs", "quality/vite.config.ts", "tsconfig.json"
  ];

  test("makes a project in a new folder: writes the files of the project (AGENTS.md for the AI agents), the first page and the defaults of CAITS", () => {
    const report = init(join(newFolder(), "My App"), "github:owner/caits#v9");

    expect([...report.written].sort()).toEqual([...PROJECT_FILES, "src/routes/_frontend/+page.marko", "test/e2e/home.spec.ts", ...DEFAULTS].sort());
    expect(report).toMatchObject({ kept: [], ignored: [], values: [] });
  });

  test("makes the folders of the contexts", () => {
    const root = join(newFolder(), "My App");

    init(root, "github:owner/caits#v9");

    expect(existsSync(join(root, "src/backend"))).toBe(true);
    expect(existsSync(join(root, "src/frontend"))).toBe(true);
  });

  test("writes the package.json of the project", () => {
    const root = join(newFolder(), "My App");

    init(root, "github:owner/caits#v9");

    expect(packageOf(root)).toMatchObject({
      name: "my-app",
      private: true,
      type: "module",
      scripts: { check: "caits check typecheck lint:code lint:architecture test:coverage --then test:e2e --then test:mutation" },
      dependencies: { marko: SUGGESTED.dependencies.marko },
      devDependencies: { "@ingenioz-it/caits": "github:owner/caits#v9", sass: SUGGESTED.devDependencies.sass, typescript: SUGGESTED.devDependencies.typescript }
    });
  });

  test("gives the server of the app ws, at the version that CAITS depends on: an image of production leaves out CAITS, a development dependency", () => {
    const root = newFolder();

    init(root, "caits");

    expect(packageOf(root).dependencies.ws).toBe(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).dependencies.ws);
  });

  test("gives the code of the app zod, at the version that CAITS uses: it reads what comes from out of the app", () => {
    const root = newFolder();

    init(root, "caits");

    expect(packageOf(root).dependencies.zod).toBe(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).devDependencies.zod);
  });

  test("overrides the versions that the tools ask for and that have an advisory, and denies the install scripts that the tools work without", () => {
    const root = newFolder();

    init(root, "caits");

    expect(packageOf(root)).toMatchObject({
      overrides: { glob: "^14.0.3", minimatch: "^11.0.3", qs: "^6.17.1" },
      allowScripts: { "@parcel/watcher": false, esbuild: false }
    });
  });

  test("gives the scripts of the project: one per kind of test, and tdd, which runs the tests, then at each save the tests that the saved file changes", () => {
    const root = newFolder();

    init(root, "caits");

    expect(Object.keys(packageOf(root).scripts)).toEqual([
      "dev", "build", "start", "typecheck", "lint", "lint:code", "lint:architecture", "test",
      "test:back:domain", "test:back:application", "test:back:presentation", "test:back:infra", "test:back:context-map", "test:back",
      "test:front:domain", "test:front:application", "test:front:presentation", "test:front:infra", "test:front:context-map", "test:front",
      "test:quality",
      "test:e2e", "test:coverage", "test:mutation", "tdd", "check"
    ]);
    expect(packageOf(root).scripts.tdd).toBe("vitest --config quality/vite.config.ts");
  });

  test("with the example, writes its src/ and test/ in place of the first page, and adds its packages", () => {
    const root = newFolder();

    const { written } = init(root, "caits", { example: newExample() });

    expect([...written].sort()).toEqual([...PROJECT_FILES, "src/routes/_frontend/+page.marko", "test/e2e/example.spec.ts", ...DEFAULTS].sort());
    expect(read(root, "src/routes/_frontend/+page.marko")).toBe("<h1>Example</h1>");
    expect(packageOf(root)).toMatchObject({
      dependencies: { "a-font": "^1.0.0", marko: SUGGESTED.dependencies.marko },
      devDependencies: { "a-tool": "^2.0.0", typescript: SUGGESTED.devDependencies.typescript }
    });
  });

  test("gets the example of a git repository at a tag, and removes its clone", () => {
    const repository = newExample("<h1>Tagged</h1>");
    git(repository, "init", "--quiet");
    git(repository, "add", ".");
    git(repository, "commit", "--quiet", "-m", "the example");
    git(repository, "tag", "v1");
    write(repository, "src/routes/_frontend/+page.marko", "<h1>After the tag</h1>");
    git(repository, "commit", "--quiet", "-am", "after the tag");
    const root = newFolder();
    const clones = () => readdirSync(tmpdir()).filter(name => name.startsWith("caits-example-"));
    const before = clones();

    const { written } = init(root, "caits", { example: `file://${repository}#v1` });

    expect(read(root, "src/routes/_frontend/+page.marko")).toBe("<h1>Tagged</h1>");
    expect(clones()).toEqual(before);
    expect(written.filter(path => path.startsWith(".git/"))).toEqual([]);
    expect(packageOf(root).dependencies).toMatchObject({ "a-font": "^1.0.0" });
  });

  test("gets CAITS from npm: this version, or a later one with the same minor version", () => {
    expect(SOURCE).toBe(`^${VERSION}`);
  });

  test("gets the example of the tag of this version of CAITS", () => {
    expect(EXAMPLE_SOURCE).toBe(`https://github.com/IngeniozIT/caits-example.git#v${VERSION}`);
  });

  /** A project without CAITS: its package.json, its tsconfig.json and its .gitignore. */
  function projectWithoutCaits() {
    const root = newFolder();
    write(root, "package.json", JSON.stringify({ name: "old", type: "commonjs", scripts: { test: "jest", other: "x" }, devDependencies: { marko: "^5.0.0" } }));
    write(root, "tsconfig.json", "{}");
    write(root, ".gitignore", "node_modules/\nmine/\n");
    return root;
  }

  test("adds CAITS to a project: keeps its files", () => {
    const root = projectWithoutCaits();

    const report = init(root, "caits");

    expect(report.kept).toEqual(["tsconfig.json"]);
    expect(read(root, "tsconfig.json")).toBe("{}");
  });

  test("adds CAITS to a project: adds to .gitignore the lines that it lacks", () => {
    const root = projectWithoutCaits();

    const report = init(root, "caits");

    expect(report.ignored).toContain("dist/");
    expect(report.ignored).not.toContain("node_modules/");
    expect(read(root, ".gitignore")).toMatch(/^node_modules\/\nmine\/\n\n# CAITS\ndist\/\n/);
  });

  test("adds CAITS to a project: tells the values of package.json that differ from those of CAITS", () => {
    const report = init(projectWithoutCaits(), "caits");

    expect(report.values).toEqual([
      { key: "type", project: "commonjs", caits: "module" },
      { key: "scripts.test", project: "jest", caits: "vitest run --config quality/vite.config.ts" },
      { key: "dependencies.marko", project: "^5.0.0", caits: SUGGESTED.dependencies.marko }
    ]);
  });

  test("adds CAITS to a project: keeps the values of package.json, and adds those that it lacks", () => {
    const root = projectWithoutCaits();

    init(root, "caits");

    const written = packageOf(root);
    expect(written).toMatchObject({ name: "old", type: "commonjs", scripts: { test: "jest", other: "x", dev: "caits dev --env .infra/dev.env" } });
    expect(written.dependencies).toEqual({ "@marko/run": SUGGESTED.dependencies["@marko/run"], ws: SUGGESTED.dependencies.ws, zod: SUGGESTED.dependencies.zod });
    expect(written.devDependencies.marko).toBe("^5.0.0");
  });

  test("adds CAITS to a project with the indentation of its package.json", () => {
    const root = newFolder();
    write(root, "package.json", '{\n\t"name": "old"\n}\n');

    init(root, "caits");

    expect(read(root, "package.json")).toBe(`${JSON.stringify(packageOf(root), null, "\t")}\n`);
  });

  test("a second run changes no file of the project", () => {
    const root = newFolder();
    init(root, "caits");
    write(root, "quality/eslint.config.js", "export default [];\n");
    const before = read(root, "package.json");

    const report = init(root, "caits");

    expect(report).toMatchObject({ written: [], ignored: [], values: [] });
    expect(read(root, "quality/eslint.config.js")).toBe("export default [];\n");
    expect(read(root, "package.json")).toBe(before);
  });

  test("without the example, writes nothing: a source that git cannot get", () => {
    const root = join(newFolder(), "app");

    expect(() => init(root, "caits", { example: `file://${join(newFolder(), "none")}#v1` })).toThrow(/^git cannot get the example from file:.*#v1:\n./s);
    expect(existsSync(root)).toBe(false);
  });

  test("without the example, writes nothing: a folder without src/", () => {
    const root = join(newFolder(), "app");

    expect(() => init(root, "caits", { example: newFolder() })).toThrow(/is not an example of CAITS: it has no folder src\//);
    expect(existsSync(root)).toBe(false);
  });

  test("refuses an example with a symbolic link, which could copy any file of the computer into the project, and writes nothing", () => {
    const example = newExample();
    const secret = join(newFolder(), "secret.txt");
    writeFileSync(secret, "a file out of the example\n");
    symlinkSync(secret, join(example, "src/secret.txt"));
    const root = join(newFolder(), "app");

    expect(() => init(root, "caits", { example })).toThrow(`${join(example, "src/secret.txt")} is a symbolic link: CAITS copies no link. Remove it, or put the file in its place.`);
    expect(existsSync(root)).toBe(false);
  });

  test("without git, says that git is missing", () => {
    const path = process.env.PATH;
    process.env.PATH = newFolder();
    try {
      expect(() => init(join(newFolder(), "app"), "caits", { example: "https://example.com/example.git#v1" }))
        .toThrow("git is not installed, or is not in the PATH: init needs it to get the example from https://example.com/example.git#v1.");
    } finally {
      process.env.PATH = path;
    }
  });

  test.for([
    ["is not JSON", "{ not json", /is not valid JSON: /],
    ["is not an object", "[]", /is not valid: it must hold an object/]
  ])("refuses a package.json that %s, names it, and writes nothing", ([, text, problem]) => {
    const root = newFolder();
    write(root, "package.json", text as string);

    expect(() => init(root, "caits")).toThrow(join(root, "package.json"));
    expect(() => init(root, "caits")).toThrow(problem);
    expect(readdirSync(root)).toEqual(["package.json"]);
  });
});

describe("install", () => {
  /** Runs install without npm, with these variables of color: the errors that it prints. */
  function errorsWithoutNpm(colors: { FORCE_COLOR?: string; NO_COLOR?: string }) {
    const errors: unknown[] = [];
    const error = vi.spyOn(console, "error").mockImplementation((message: unknown) => { errors.push(message); });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { PATH: path, FORCE_COLOR: force, NO_COLOR: no } = process.env;
    process.env.PATH = newFolder();
    delete process.env.FORCE_COLOR;
    delete process.env.NO_COLOR;
    Object.assign(process.env, colors);
    try {
      expect(install(newFolder())).toBe(false);
    } finally {
      // A variable set to undefined would become the text "undefined": the variables that were not set go away.
      for (const [name, value] of Object.entries({ PATH: path, FORCE_COLOR: force, NO_COLOR: no })) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      error.mockRestore();
      log.mockRestore();
    }
    return errors;
  }

  test("without npm, fails, and says that npm is missing", () => {
    expect(errorsWithoutNpm({ NO_COLOR: "1" })).toEqual(["npm is not installed, or is not in the PATH."]);
  });

  test("in a terminal, says it in red", () => {
    expect(errorsWithoutNpm({ FORCE_COLOR: "1" })).toEqual(["\u001b[31mnpm is not installed, or is not in the PATH.\u001b[39m"]);
  });
});

describe("update", () => {
  test("replaces quality/caits/ with the defaults of the installed CAITS, each marked with its version", () => {
    const root = newFolder();
    init(root, "caits");
    write(root, "quality/caits/eslint.js", "changed by hand\n");
    write(root, "quality/caits/old.js", "a default that CAITS no longer gives\n");
    write(root, "quality/caits/former/old.js", "a default in a folder that CAITS no longer gives\n");

    expect(update(root)).toEqual(["quality/caits/eslint.js"]);

    expect(read(root, "quality/caits/eslint.js")).toMatch(new RegExp(`^// CAITS ${VERSION} wrote this file\\. Do not change it`));
    expect(read(root, "quality/caits/.gitattributes")).toMatch(new RegExp(`^# CAITS ${VERSION} wrote this file\\. Do not change it`));
    expect(existsSync(join(root, "quality/caits/old.js"))).toBe(false);
    expect(existsSync(join(root, "quality/caits/former/old.js"))).toBe(false);
  });

  test("leaves quality/caits/ as it is when it holds the defaults already: a development server that watches it does not restart", () => {
    const root = newFolder();
    update(root);
    const before = new Date("2020-01-01T00:00:00Z");
    for (const file of DEFAULTS) utimesSync(join(root, file), before, before);

    expect(update(root)).toEqual([]);

    for (const file of DEFAULTS) expect(statSync(join(root, file)).mtime).toEqual(before);
  });

  test("writes only the defaults that change: a development server that watches the others does not restart", () => {
    const root = newFolder();
    update(root);
    const before = new Date("2020-01-01T00:00:00Z");
    for (const file of DEFAULTS) utimesSync(join(root, file), before, before);
    const changed = "quality/caits/eslint.js";
    const others = DEFAULTS.filter(file => file !== changed);
    write(root, changed, "an older default\n");
    utimesSync(join(root, changed), before, before);

    update(root);

    expect(statSync(join(root, changed)).mtime).not.toEqual(before);
    expect(read(root, changed)).toMatch(new RegExp(`^// CAITS ${VERSION} wrote this file`));
    for (const file of others) expect(statSync(join(root, file)).mtime).toEqual(before);
  });

  test("marks the defaults as generated files, which a review of the project and the diff of a pull request leave aside", () => {
    const root = newFolder();
    git(root, "init");
    write(root, "quality/vite.config.ts", "// a file of the project\n");

    update(root);

    const attributes = execFileSync("git", ["check-attr", "linguist-generated", "--", ...DEFAULTS, "quality/vite.config.ts"], { cwd: root, encoding: "utf8" });
    expect(attributes).toBe([...DEFAULTS.map(file => `${file}: linguist-generated: set\n`), "quality/vite.config.ts: linguist-generated: unspecified\n"].join(""));
  });

  test("without quality/caits/, the defaults have no version", () => {
    expect(defaultsVersions(newFolder())).toEqual([]);
  });

  test("after an update, the defaults have the version of the installed CAITS", () => {
    const root = newFolder();
    update(root);

    expect(defaultsVersions(root)).toEqual([VERSION]);
  });

  test("defaults that two versions of CAITS wrote have both versions", () => {
    const root = newFolder();
    update(root);
    write(root, "quality/caits/vite.ts", read(root, "quality/caits/vite.ts").replace(`CAITS ${VERSION}`, "CAITS 0.0.1"));

    expect(defaultsVersions(root)).toEqual([VERSION, "0.0.1"]);
  });

  test("a default whose first line is not the mark of CAITS comes from an unknown version", () => {
    const root = newFolder();
    update(root);
    write(root, "quality/caits/vite.ts", `// changed by hand\n${read(root, "quality/caits/vite.ts")}`);

    expect(defaultsVersions(root)).toEqual([VERSION, "unknown"]);
  });

  test("tells which packages of the project have another version than the one that CAITS suggests, or another override, and changes none", () => {
    const root = newFolder();
    write(root, "package.json", JSON.stringify({
      dependencies: { marko: SUGGESTED.dependencies.marko },
      devDependencies: { vitest: "^4.0.0", other: "^1.0.0" },
      overrides: { minimatch: "^11.0.1", qs: "^6.17.1", other: "^2.0.0" }
    }));

    expect(otherVersions(root)).toEqual([
      { key: "vitest", project: "^4.0.0", caits: SUGGESTED.devDependencies.vitest },
      { key: "overrides.minimatch", project: "^11.0.1", caits: "^11.0.3" }
    ]);
  });

  describe("updatePackage: the package.json of a project, brought to this version of CAITS", () => {
    test("adds the values that it lacks: a script after the one that comes before it in CAITS, another value at the end of its section", () => {
      const root = newFolder();
      init(root, "caits");
      const order = Object.keys(packageOf(root).scripts);
      const { scripts: { dev, tdd, "test:back:domain": domain, "test:back": back, ...scripts }, overrides: { qs, ...overrides }, allowScripts, ...project } = packageOf(root);
      write(root, "package.json", JSON.stringify({ ...project, scripts: { mine: "node mine.js", ...scripts }, overrides }));

      expect(updatePackage(root)).toEqual({
        added: [
          { key: "scripts", name: "dev", value: dev },
          { key: "scripts", name: "test:back:domain", value: domain },
          { key: "scripts", name: "test:back", value: back },
          { key: "scripts", name: "tdd", value: tdd },
          { key: "overrides", name: "qs", value: qs },
          { key: "allowScripts", name: "@parcel/watcher", value: allowScripts["@parcel/watcher"] },
          { key: "allowScripts", name: "esbuild", value: allowScripts.esbuild }
        ],
        replaced: [],
        removed: []
      });
      const written = packageOf(root);
      expect(Object.keys(written.scripts)).toEqual(["dev", "mine", ...order.slice(1)]);
      expect(written.overrides).toEqual({ ...overrides, qs });
      expect(written.allowScripts).toEqual(allowScripts);
      // A file on one line, as JSON.stringify writes it, takes the indentation of npm: two spaces.
      expect(read(root, "package.json")).toBe(`${JSON.stringify(written, null, 2)}\n`);
    });

    test("gives a script that still has the value of a former CAITS the value of this one, or removes it when CAITS gives it no more", () => {
      const root = newFolder();
      write(root, "package.json", JSON.stringify({ scripts: {
        dev: "caits dev",
        start: "node dist/index.mjs",
        typecheck: "npm run build && mtc",
        test: "vitest run --config quality/vite.config.ts",
        "test:e2e": "caits e2e",
        "test:mutation": "caits mutation",
        "test:unit": "vitest run --config quality/vite.config.ts --exclude '**/infra/**/*.test.ts' --exclude '**/*.integration.test.ts'",
        "test:contracts": "vitest run --config quality/vite.config.ts /infra/",
        "test:integration": "vitest run --config quality/vite.config.ts .integration.test.ts",
        check: "caits check typecheck lint:code lint:architecture test:coverage test:mutation test:e2e"
      } }));

      const { replaced, removed } = updatePackage(root);

      expect({ replaced, removed }).toEqual({ replaced: ["dev", "start", "typecheck", "test:e2e", "test:mutation", "check"], removed: ["test:unit", "test:contracts", "test:integration"] });
      expect(packageOf(root).scripts).toMatchObject({
        dev: "caits dev --env .infra/dev.env",
        start: "node dist/index.mjs --env .infra/prod.env",
        typecheck: "npm run build && caits typecheck",
        "test:e2e": "caits e2e --env .infra/e2e.env",
        "test:mutation": "caits mutation --env .infra/test.env",
        check: "caits check typecheck lint:code lint:architecture test:coverage --then test:e2e --then test:mutation"
      });
    });

    test("keeps the values that the project chose: a script of CAITS that it changed, and a former one that it changed", () => {
      const root = newFolder();
      write(root, "package.json", JSON.stringify({ scripts: { build: "node build.js", "test:unit": "vitest run --project 'back:*'" } }));

      const { replaced, removed } = updatePackage(root);

      expect({ replaced, removed }).toEqual({ replaced: [], removed: [] });
      expect(packageOf(root).scripts).toMatchObject({ build: "node build.js", "test:unit": "vitest run --project 'back:*'" });
    });

    test("keeps the indentation of the file", () => {
      const root = newFolder();
      init(root, "caits");
      const { scripts: { tdd: _tdd, ...scripts }, ...project } = packageOf(root);
      write(root, "package.json", `${JSON.stringify({ ...project, scripts }, null, "\t")}\n`);

      updatePackage(root);

      expect(read(root, "package.json")).toBe(`${JSON.stringify(packageOf(root), null, "\t")}\n`);
    });

    test("writes the file only when it changes", () => {
      const root = newFolder();
      init(root, "caits");
      const past = new Date(2020, 0, 1);
      utimesSync(join(root, "package.json"), past, past);

      expect(updatePackage(root)).toEqual({ added: [], replaced: [], removed: [] });
      expect(statSync(join(root, "package.json")).mtime).toEqual(past);
    });

    test("changes nothing in a folder without package.json", () => {
      const root = newFolder();

      expect(updatePackage(root)).toEqual({ added: [], replaced: [], removed: [] });
      expect(existsSync(join(root, "package.json"))).toBe(false);
    });
  });

  test("tells which packages that CAITS needs the project does not have, as a dependency or a development dependency", () => {
    const root = newFolder();
    const { "@stryker-mutator/vitest-runner": runner, ...devDependencies } = SUGGESTED.devDependencies;
    const { marko, ...dependencies } = SUGGESTED.dependencies;
    write(root, "package.json", JSON.stringify({ dependencies, devDependencies: { ...devDependencies, marko } }));

    expect(missingPackages(root)).toEqual({ dependencies: [], devDependencies: [`@stryker-mutator/vitest-runner@${runner}`] });
  });

  test("needs no package in a folder without package.json", () => {
    expect(missingPackages(newFolder())).toEqual({ dependencies: [], devDependencies: [] });
  });
});
