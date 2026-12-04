import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SUGGESTED, VERSION } from "./init.js";

const CAITS = join(import.meta.dirname, "caits.js");

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

function newFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "caits-command-"));
  folders.push(folder);
  return folder;
}

/**
 * Runs the command of CAITS in a folder, without colors or with those of a terminal, and these variables: its exit code, and what it
 * prints. The number of processes of the mutation tests of this computer stays out: the tests give the same results on each computer.
 */
function run(colored: boolean, cwd: string, args: string[], variables: Record<string, string> = {}) {
  const { FORCE_COLOR: _force, NO_COLOR: _no, MUTATION_CONCURRENCY: _concurrency, ...env } = process.env;
  const { status, stdout, stderr } = spawnSync(process.execPath, [CAITS, ...args], { cwd, env: { ...env, ...(colored ? { FORCE_COLOR: "1" } : { NO_COLOR: "1" }), ...variables }, encoding: "utf8" });
  return { status, stdout, stderr };
}

/** Runs the command of CAITS in a folder, as in a pipe: without colors. */
const caits = (cwd: string, ...args: string[]) => run(false, cwd, args);

/** Runs the command of CAITS in a folder, as in a terminal: with colors. */
const caitsInColor = (cwd: string, ...args: string[]) => run(true, cwd, args);

const red = (text: string) => `\u001b[31m${text}\u001b[39m`;
const green = (text: string) => `\u001b[32m${text}\u001b[39m`;
const yellow = (text: string) => `\u001b[33m${text}\u001b[39m`;
const cyan = (text: string) => `\u001b[36m${text}\u001b[39m`;
const bold = (text: string) => `\u001b[1m${text}\u001b[22m`;
const dim = (text: string) => `\u001b[2m${text}\u001b[22m`;

describe("the command caits", () => {
  test("--version gives the version of CAITS", () => {
    expect(caits(newFolder(), "--version")).toEqual({ status: 0, stdout: `${VERSION}\n`, stderr: "" });
  });

  test.for(["--help", "-h", "init --help", "init my-app -h", "update --help", "e2e --help", "check --help"])("`caits %s` gives the usage, and does nothing else", args => {
    const folder = newFolder();

    const { status, stdout, stderr } = caits(folder, ...args.split(" "));

    expect(status).toBe(0);
    expect(stdout).toMatch(/^Usage: caits <command>\n/);
    expect(stderr).toBe("");
    expect(readdirSync(folder)).toEqual([]);
  });

  test("without a command, gives the usage, and fails", () => {
    const { status, stderr } = caits(newFolder());

    expect(status).toBe(1);
    expect(stderr).toMatch(/^Usage: caits <command>\n/);
  });

  test.for([
    ["an unknown command", ["deploy"], "Unknown command: deploy."],
    ["an unknown option", ["--verbose"], "Unknown option: --verbose."],
    ["an unknown option of init", ["init", "my-app", "--exmaple"], "Unknown option: --exmaple."],
    ["an option of init without its value", ["init", "my-app", "--caits"], "The option --caits needs a value: --caits <value>."],
    ["an option of init with another option for its value", ["init", "my-app", "--example-source", "--no-install"], "The option --example-source needs a value: --example-source <value>."],
    ["an option of init that takes no value", ["init", "my-app", "--example=yes"], "The option --example takes no value."],
    ["two folders for init", ["init", "my-app", "other"], "init takes one folder, not 2: my-app other."],
    ["an argument of update", ["update", "now"], "update takes no argument: now."]
  ] as const)("refuses %s, says why, and tells where to read the usage", ([, args, message]) => {
    const folder = newFolder();

    const { status, stdout, stderr } = caits(folder, ...args);

    expect(status).toBe(1);
    expect(stdout).toBe("");
    expect(stderr).toBe(`${message}\nRun \`caits --help\`.\n`);
    expect(readdirSync(folder)).toEqual([]);
  });

  test("init: the next steps quote a folder whose name has a space", () => {
    const folder = newFolder();

    const { status, stdout } = caits(folder, "init", "My App", "--no-install");

    expect(status).toBe(0);
    expect(stdout).toContain("\nNext:\n  cd 'My App'\n  npm install\n");
  });

  /** A project whose file of variables of dev, .infra/dev.env, gives the port 3177. */
  function projectOnPort3177() {
    const folder = newFolder();
    writeFileSync(join(folder, "package.json"), `{ "name": "app", "private": true }\n`);
    mkdirSync(join(folder, ".infra"));
    writeFileSync(join(folder, ".infra/dev.env"), "PORT=3177\n");
    return folder;
  }

  test("init: the next steps give the port of the app that the file of variables of dev, .infra/dev.env, gives", () => {
    expect(run(false, projectOnPort3177(), ["init", ".", "--no-install"], { PORT: "" }).stdout).toContain("  npm run dev      starts the app on http://localhost:3177\n");
  });

  test("init: with the port 0, the next steps say that the app starts on a free port", () => {
    expect(run(false, projectOnPort3177(), ["init", ".", "--no-install"], { PORT: "0" }).stdout).toContain("  npm run dev      starts the app on a free port, which it gives\n");
  });

  test("init: a package.json that is not JSON is named, and nothing is written", () => {
    const folder = newFolder();
    writeFileSync(join(folder, "package.json"), "{ not json");

    const { status, stderr } = caits(folder, "init", ".", "--no-install");

    expect(status).toBe(1);
    expect(stderr).toMatch(new RegExp(`^${join(folder, "package.json")} is not valid JSON: `));
    expect(readdirSync(folder)).toEqual(["package.json"]);
  });

  test("architecture: without the file of the rules, says how to get it", () => {
    const { status, stderr } = caits(newFolder(), "architecture");

    expect(status).toBe(1);
    expect(stderr).toContain("quality/architecture.mjs is missing: it gives the rules that `caits architecture` checks. Run `npx caits init .` to write it.\n");
    expect(stderr).not.toMatch(/\n +at /);
  });

  test.for([["1 architecture violation.", 1], ["2 architecture violations.", 2]])("architecture: counts the violations: %s", ([total, count]) => {
    const folder = newFolder();
    mkdirSync(join(folder, "quality"));
    const rule = `{ name: "always-wrong", description: "Fails.", on: "project", check: () => Array.from({ length: ${count} }, (_, index) => ({ file: "f" + index, message: "wrong" })) }`;
    writeFileSync(join(folder, "quality/architecture.mjs"), `export default [${rule}];\n`);

    const { status, stderr } = caits(folder, "architecture");

    expect(status).toBe(1);
    expect(stderr).toContain(`f0 [always-wrong] wrong\n`);
    expect(stderr).toMatch(new RegExp(`\\n${total}\\n$`));
  });

  test("architecture: prints each violation at its line, when the rule points at one", () => {
    const folder = newFolder();
    mkdirSync(join(folder, "quality"));
    const rule = `{ name: "always-wrong", description: "Fails.", on: "project", check: () => [{ file: "src/a.ts", line: 3, message: "It is wrong. Fix it." }, { file: "src/b.ts", message: "It is wrong too." }] }`;
    writeFileSync(join(folder, "quality/architecture.mjs"), `export default [${rule}];\n`);

    const { stderr } = caits(folder, "architecture");

    expect(stderr.endsWith("src/a.ts:3 [always-wrong] It is wrong. Fix it.\nsrc/b.ts [always-wrong] It is wrong too.\n\n2 architecture violations.\n")).toBe(true);
  });

  describe("the variables of the file of variables of the project", () => {
    /**
     * A project whose Stryker and Playwright are fakes: each says the ports, the environment and the arguments that it gets, and a
     * variable of the app in the .env file. Its end-to-end tests have no server.
     */
    function projectWithEnv(env: string) {
      const folder = newFolder();
      writeFileSync(join(folder, "package.json"), `{ "name": "app", "private": true, "scripts": { "build": "true" } }\n`);
      mkdirSync(join(folder, "quality/caits"), { recursive: true });
      writeFileSync(join(folder, "quality/stryker.config.mjs"), "export default {};\n");
      writeFileSync(join(folder, "quality/playwright.config.ts"), "export default {};\n");
      mkdirSync(join(folder, "node_modules/.bin"), { recursive: true });
      for (const tool of ["stryker", "playwright"]) {
        writeFileSync(join(folder, `node_modules/.bin/${tool}`), `#!/bin/sh\necho "${tool}: port \${PORT:-none}, hmr \${HMR_PORT:-none}, environment \${ENVIRONMENT:-none}, data \${DATA_DIR:-none}, $*"\nexit 1\n`);
        chmodSync(join(folder, `node_modules/.bin/${tool}`), 0o755);
      }
      writeFileSync(join(folder, ".env"), env);
      return folder;
    }
    /** No port in the environment, nor ENVIRONMENT, nor DATA_DIR: an empty variable counts as none. */
    const none = { PORT: "", HMR_PORT: "", ENVIRONMENT: "", DATA_DIR: "" };

    test("a command gives its tool every variable of the file, for the app: those that the command does not read too", () => {
      const folder = projectWithEnv("PORT=3177\nHMR_PORT=24777\nENVIRONMENT=e2e\nDATA_DIR=/data\n");

      expect(run(false, folder, ["e2e"], none).stdout).toContain("playwright: port 3177, hmr 24777, environment e2e, data /data, test --config quality/playwright.config.ts --pass-with-no-tests\n");
      expect(run(false, folder, ["mutation"], none).stdout).toContain("stryker: port 3177, hmr 24777, environment e2e, data /data, run quality/stryker.config.mjs\n");
    });

    test("a variable of the environment wins over the file", () => {
      const folder = projectWithEnv("ENVIRONMENT=e2e\nDATA_DIR=/data\n");

      expect(run(false, folder, ["e2e"], { ...none, DATA_DIR: "/other" }).stdout).toContain("playwright: port none, hmr none, environment e2e, data /other, test --config quality/playwright.config.ts --pass-with-no-tests\n");
    });

    test("--env gives the file of variables: the command reads its variables there, not in .env, and its tool gets the other arguments", () => {
      const folder = projectWithEnv("ENVIRONMENT=dev\nMUTATION_CONCURRENCY=2\n");
      mkdirSync(join(folder, ".infra"));
      writeFileSync(join(folder, ".infra/e2e.env"), "ENVIRONMENT=e2e\nMUTATION_CONCURRENCY=6\n");

      expect(run(false, folder, ["e2e", "--env", ".infra/e2e.env", "--grep", "notes"], none).stdout)
        .toContain("playwright: port none, hmr none, environment e2e, data none, test --config quality/playwright.config.ts --pass-with-no-tests --grep notes\n");
      expect(run(false, folder, ["mutation", "--env=.infra/e2e.env"], none).stdout).toContain("stryker: port none, hmr none, environment e2e, data none, run quality/stryker.config.mjs --concurrency 6\n");
    });

    test("a file that --env gives and that is missing stops the command before its tool, and says why", () => {
      const { status, stdout, stderr } = run(false, projectWithEnv(""), ["e2e", "--env", ".infra/e2e.env"], none);

      expect([status, stdout, stderr]).toEqual([1, "", "The file of variables .infra/e2e.env, which --env gives, is missing.\n"]);
    });

    test("a command that reads no variable gives --env to its tool", () => {
      const folder = projectWithEnv("");
      writeFileSync(join(folder, "package.json"), `{ "name": "app", "private": true, "scripts": { "--env": "echo the script --env" } }\n`);

      expect(run(false, folder, ["check", "--env"], none).stdout).toContain("--env passed in");
    });

    test("the end-to-end tests build the app first, then run Playwright with the arguments given, and pass without a test", () => {
      const folder = projectWithEnv("");
      writeFileSync(join(folder, "node_modules/.bin/playwright"), '#!/bin/sh\necho "playwright $*"\n');

      expect(run(false, folder, ["e2e", "--grep", "messages"], none).stdout).toContain("playwright test --config quality/playwright.config.ts --pass-with-no-tests --grep messages\n");
    });

    test("a build that fails runs no end-to-end test, and keeps its exit code", () => {
      const folder = projectWithEnv("");
      writeFileSync(join(folder, "package.json"), `{ "name": "app", "private": true, "scripts": { "build": "exit 3" } }\n`);

      const { status, stdout } = run(false, folder, ["e2e"], none);

      expect([status, stdout.includes("playwright")]).toEqual([3, false]);
    });

    test("end-to-end tests that cannot start their tool stop, and say why", () => {
      const { status, stderr } = run(false, projectWithEnv(""), ["e2e"], { ...none, PATH: newFolder() });

      expect(status).toBe(1);
      expect(stderr).toContain("\nspawn npm ENOENT\n");
    });

    test("a port that is not one stops the command that reads it before its tool, and says why", () => {
      const { status, stdout, stderr } = run(false, projectWithEnv("HMR_PORT=43a1\n"), ["dev"], none);

      expect(status).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toBe('HMR_PORT is "43a1" in .env: a port is a whole number from 1 to 65535.\n');
    });

    test("a port that is not one does not stop a command that does not read it", () => {
      expect(run(false, projectWithEnv("HMR_PORT=43a1\n"), ["mutation"], none).stdout).toContain("stryker: port none, hmr 43a1, environment none, data none, run quality/stryker.config.mjs\n");
    });
  });

  describe("in a terminal, with colors", () => {
    test("an error in red, and where to read the usage dim", () => {
      expect(caitsInColor(newFolder(), "deploy").stderr).toBe(`${red("Unknown command: deploy.")}\n${dim("Run `caits --help`.")}\n`);
    });

    test("architecture: the file and its line in cyan, the rule dim, the message as it is, and the count in red", () => {
      const folder = newFolder();
      mkdirSync(join(folder, "quality"));
      const rule = `{ name: "always-wrong", description: "Fails.", on: "project", check: () => [{ file: "src/a.ts", line: 3, message: "It is wrong. Fix it." }] }`;
      writeFileSync(join(folder, "quality/architecture.mjs"), `export default [${rule}];\n`);

      const { stderr } = caitsInColor(folder, "architecture");

      expect(stderr.endsWith(`${cyan("src/a.ts:3")} ${dim("[always-wrong]")} It is wrong. Fix it.\n\n${red(bold("1 architecture violation."))}\n`)).toBe(true);
    });

    test("architecture: the project that respects every rule in green, and the warning of old defaults in yellow", () => {
      const folder = newFolder();
      mkdirSync(join(folder, "quality"));
      writeFileSync(join(folder, "quality/architecture.mjs"), "export default [];\n");

      const { stdout, stderr } = caitsInColor(folder, "architecture");

      expect(stdout).toBe(`${green("Architecture: 0 production files and 0 test files respect the 0 rules.")}\n`);
      expect(stderr).toBe(`${yellow("Warning:")} quality/caits/ is missing, but CAITS ${VERSION} is installed. Run \`npx caits update\`.\n\n`);
    });

    test("init: the files that it wrote in green, Next in bold, and the command of each step in cyan", () => {
      const { stdout } = caitsInColor(newFolder(), "init", "My App", "--no-install");

      expect(stdout).toMatch(new RegExp(`\\n${green("Wrote \\d+ files\\. CAITS owns those of quality/caits/: the others are yours\\.").replaceAll("[", "\\[")}\\n`));
      expect(stdout).toContain(`\n${bold("Next:")}\n  ${cyan("cd 'My App'")}\n  ${cyan("npm install")}\n  ${cyan("npx playwright install chromium")}\n  ${cyan("npm run dev")}      starts the app on http://localhost:3000\n`);
    });

    test("update: the files that it wrote in green, and the other versions that CAITS suggests in yellow", () => {
      const folder = newFolder();
      writeFileSync(join(folder, "package.json"), JSON.stringify({ devDependencies: { vitest: "^1.0.0" } }));

      const { stdout } = caitsInColor(folder, "update");

      expect(stdout).toMatch(new RegExp(`^${green(`CAITS ${VERSION}: wrote \\d+ files in quality/caits/\\.`).replaceAll("[", "\\[")}\\n`));
      expect(stdout).toContain(`${yellow(`CAITS ${VERSION} suggests other versions of these packages. Change them in package.json if you agree:`)}\n  vitest: "^1.0.0"`);
    });

    test("update: the packages that package.json lacks in yellow, and the commands that add them in cyan", () => {
      const folder = newFolder();
      writeFileSync(join(folder, "package.json"), JSON.stringify({ devDependencies: { vitest: "^1.0.0" } }));

      const { stdout } = caitsInColor(folder, "update");

      expect(stdout).toContain(`${yellow(`CAITS ${VERSION} needs packages that package.json does not have. Add them:`)}\n  ${cyan(`npm install "@marko/run@${SUGGESTED.dependencies["@marko/run"]}" "marko@${SUGGESTED.dependencies.marko}" "ws@${SUGGESTED.dependencies.ws}" "zod@${SUGGESTED.dependencies.zod}"`)}\n  \u001b[36mnpm install --save-dev "@eslint/js@`);
      expect(stdout).toContain(`"@stryker-mutator/vitest-runner@${SUGGESTED.devDependencies["@stryker-mutator/vitest-runner"]}"`);
    });

    test("update: what it wrote in package.json in green, each value, and npm install in cyan when it added an override", () => {
      const folder = newFolder();
      writeFileSync(join(folder, "package.json"), JSON.stringify({ devDependencies: { vitest: "^1.0.0" } }));

      const { stdout } = caitsInColor(folder, "update");

      expect(stdout).toContain(`${green(`CAITS ${VERSION}: updated package.json.`)}\n  Wrote scripts.dev, scripts.build, `);
      expect(stdout).toContain(", scripts.check, type, imports.#backend/*, imports.#frontend/*, engines.node, overrides.glob, overrides.minimatch, overrides.qs, allowScripts.@parcel/watcher, allowScripts.esbuild.\n");
      expect(stdout).toContain(`  npm reads the overrides and allowScripts when it installs: run ${cyan("npm install")}.\n`);
    });
  });

  test("update: replaces in package.json the scripts of a former CAITS, and removes those that CAITS gives no more", () => {
    const folder = newFolder();
    writeFileSync(join(folder, "package.json"), JSON.stringify({ scripts: {
      "test:unit": "vitest run --config quality/vite.config.ts --exclude '**/infra/**/*.test.ts' --exclude '**/*.integration.test.ts'",
      check: "caits check typecheck lint:code lint:architecture test:coverage test:mutation test:e2e"
    } }));

    const { stdout } = caits(folder, "update");

    expect(stdout).toContain(", scripts.check.\n  Removed scripts.test:unit, which CAITS gives no more.\n");
  });

  test("update: tells nothing of package.json when it is up to date", () => {
    const folder = newFolder();
    writeFileSync(join(folder, "package.json"), "{}");
    caits(folder, "update");

    expect(caits(folder, "update").stdout).not.toContain("package.json.");
  });

  test("update: an update that adds only scripts asks for no npm install", () => {
    const folder = newFolder();
    writeFileSync(join(folder, "package.json"), "{}");
    caits(folder, "update");
    const project = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as { scripts: Record<string, string> };
    delete project.scripts.tdd;
    writeFileSync(join(folder, "package.json"), JSON.stringify(project));

    const { stdout } = caits(folder, "update");

    expect(stdout).toContain(`CAITS ${VERSION}: updated package.json.\n  Wrote scripts.tdd.\n`);
    expect(stdout).not.toContain("npm reads the overrides");
  });

  describe("architecture: the packages that each layer may import", () => {
    /** A project whose one rule says the packages that it reads. */
    function projectWithPackages(files: Record<string, string>) {
      const folder = newFolder();
      mkdirSync(join(folder, "quality/caits"), { recursive: true });
      const rule = `{ name: "packages", description: "Says the packages.", on: "project", check: ({ packages }) => [{ file: "quality", message: JSON.stringify(packages) }] }`;
      writeFileSync(join(folder, "quality/architecture.mjs"), `export default [${rule}];\n`);
      for (const [path, text] of Object.entries(files)) writeFileSync(join(folder, path), text);
      return caits(folder, "architecture").stderr;
    }

    test("are those of quality/imports.mjs, the file of the project", () => {
      expect(projectWithPackages({
        "quality/imports.mjs": 'export default { domain: ["uuid"] };\n',
        "quality/caits/imports.mjs": 'export const allowed = { domain: [] };\n'
      })).toContain('quality [packages] {"domain":["uuid"]}\n');
    });

    test("are those of CAITS, quality/caits/imports.mjs, when the project has none", () => {
      expect(projectWithPackages({ "quality/caits/imports.mjs": 'export const allowed = { domain: ["@ingenioz-it/caits/Token"] };\n' }))
        .toContain('quality [packages] {"domain":["@ingenioz-it/caits/Token"]}\n');
    });

    test("are none without either file: every layer imports any package", () => {
      expect(projectWithPackages({})).toContain("quality [packages] {}\n");
    });

    test("are lists of names, by the key of a layer", () => {
      expect(projectWithPackages({ "quality/imports.mjs": 'export default { domian: ["uuid"] };\n' }))
        .toContain("quality/imports.mjs must export the packages that each layer may import, as lists of names: { domain: […], application: […], presentation: […], infra: […], di: […], contextMap: […] } (domian)");
    });
  });

  describe("mutation: Stryker, then the score of each file and the survivors, also when Stryker fails", () => {
    const REPORT = "reports/mutation/mutation.json";
    const PAGE = "reports/mutation/index.html";
    type Mutant = { status: string; statusReason?: string };
    const mutant = ({ status, statusReason }: Mutant, line: number) => ({ status, statusReason, mutatorName: "EqualityOperator", replacement: "a >= b", location: { start: { line, column: 4 }, end: { line, column: 9 } } });
    const reportOf = (...mutants: (string | Mutant)[]) => ({ files: { "src/Message.ts": { source: "line 1\nif (a > b) throw\nwhile (a > b) a++\n", mutants: mutants.map((m, index) => mutant(typeof m === "string" ? { status: m } : m, index + 1)) } } });
    /** A mutant that the clock of Stryker stopped: Stryker gives no reason. */
    const late = { status: "Timeout" };
    /** A mutant that the counter of Stryker stopped: its code ran too many times. */
    const looping = { status: "Timeout", statusReason: "Hit limit reached (5/4)" };

    /** The page of a report, as Stryker writes it: the report in a line of its script, with each < broken apart. */
    const pageOf = (report: unknown) => `<html><body>\n    <script>\n      const app = document.querySelector('mutation-test-report-app');\n      app.report = ${JSON.stringify(report).replaceAll("<", '<"+"')};\n    </script>\n</body></html>\n`;

    /**
     * A project whose Stryker is a fake: it says how it was called and where the tests write their temporary files, writes there, writes
     * the report and its page when it has one, and exits with the code.
     */
    function projectWithStryker(code: number, report?: unknown, { config = "export default {};\n" }: { config?: string } = {}) {
      const folder = newFolder();
      writeFileSync(join(folder, "package.json"), `{ "name": "app", "private": true }\n`);
      mkdirSync(join(folder, "quality/caits"), { recursive: true });
      writeFileSync(join(folder, "quality/stryker.config.mjs"), config);
      mkdirSync(join(folder, "node_modules/.bin"), { recursive: true });
      const write = (written: unknown, file = REPORT, text = JSON.stringify(written)) => written === undefined ? "" : `mkdir -p reports/mutation && cat > ${file} <<'EOF'\n${text}\nEOF\n`;
      writeFileSync(join(folder, "node_modules/.bin/stryker"), `#!/bin/sh\necho "stryker $*"\necho "temporary $TMPDIR"\ntouch "$TMPDIR/left"\n${report === undefined ? "" : write(report, PAGE, pageOf(report))}${write(report)}exit ${code}\n`);
      chmodSync(join(folder, "node_modules/.bin/stryker"), 0o755);
      return folder;
    }

    test("under the threshold, gives the output of Stryker, then the survivors, and keeps the exit code of Stryker", () => {
      const folder = projectWithStryker(1, reportOf("Killed", "Survived"));

      const { status, stdout } = caits(folder, "mutation");

      expect(status).toBe(1);
      expect(stdout).toContain("stryker run quality/stryker.config.mjs\n");
      expect(stdout).toContain("Mutation score: 50.0%  (1 killed of 2 valid mutants)\n");
      expect(stdout).toContain("L2 [survived] EqualityOperator: if (a > b) throw  →  a >= b\n");
      expect(stdout.indexOf("stryker run")).toBeLessThan(stdout.indexOf("Mutation score"));
    });

    test("at 100%, gives the score of each file, and passes: a mutant that the counter of Stryker stopped loops, and is killed", () => {
      const folder = projectWithStryker(0, reportOf("Killed", looping));

      const { status, stdout } = caits(folder, "mutation");

      expect(status).toBe(0);
      expect(stdout).toContain("Mutation score: 100.0%  (2 killed of 2 valid mutants)\n");
      expect(stdout).not.toContain("[survived]");
      expect(stdout.match(/stryker run/g)).toHaveLength(1);
    });

    test("counts as killed, in one run, a mutant that the clock stopped, and lists it: it loops without end, or survives on a machine too loaded", () => {
      const folder = projectWithStryker(0, reportOf("Killed", late, looping));

      const { status, stdout } = caits(folder, "mutation");

      expect(status).toBe(0);
      expect(stdout.match(/stryker run/g)).toHaveLength(1);
      expect(stdout).toContain("Mutation score: 100.0%  (3 killed of 3 valid mutants)\n");
      expect(stdout).toContain("L2 [clock] EqualityOperator: if (a > b) throw  →  a >= b\n");
      expect(stdout).not.toContain("L3 [");
      expect(stdout).toContain("\n1 mutant ran past its time on the clock, and counts as killed: it loops without end, or survives on a machine too loaded. It is listed with [clock].\n");
    });

    describe("incremental mode, where Stryker keeps the results of a run for the next", () => {
      const KEPT = "reports/kept.json";
      const incremental = `export default { incremental: true, incrementalFile: "${KEPT}" };\n`;
      /** The results that Stryker keeps, as it would write them at the end of a run. */
      const keep = (folder: string) => {
        mkdirSync(join(folder, "reports"), { recursive: true });
        writeFileSync(join(folder, KEPT), "{}");
      };

      test("reuses them while the dependencies and the configuration stay the same", () => {
        const folder = projectWithStryker(0, reportOf("Killed"), { config: incremental });

        expect(caits(folder, "mutation").stdout).toContain("stryker run quality/stryker.config.mjs\n");
        keep(folder);
        expect(caits(folder, "mutation").stdout).toContain("stryker run quality/stryker.config.mjs\n");
      });

      test.for([
        ["package.json", "package.json"],
        ["package-lock.json", "package-lock.json"],
        ["tsconfig.json", "tsconfig.json"],
        ["a configuration at the root", "vitest.config.ts"],
        ["a file of quality/", "quality/caits/vite.ts"]
      ])("runs every mutant again when %s changes: Stryker would reuse results that they change", ([, file]) => {
        const folder = projectWithStryker(0, reportOf("Killed"), { config: incremental });
        caits(folder, "mutation");
        keep(folder);
        writeFileSync(join(folder, file), "changed\n");

        const { stdout } = caits(folder, "mutation");

        expect(stdout).toContain("The dependencies or the configuration changed since the last run: every mutant runs again.\n");
        expect(stdout).toContain("stryker run quality/stryker.config.mjs --force\n");
        expect(caits(folder, "mutation").stdout).toContain("stryker run quality/stryker.config.mjs\n");
      });

      test("tests again each mutant that it did not kill, whatever changed: a new test may kill a static mutant, and Stryker would not see it", () => {
        const folder = projectWithStryker(0, reportOf("Killed"), { config: incremental });
        caits(folder, "mutation");
        const statuses = ["Killed", "Timeout", "Survived", "NoCoverage", "RuntimeError", "CompileError"];
        writeFileSync(join(folder, KEPT), JSON.stringify({ files: { "src/a.ts": { mutants: statuses.map(status => ({ status })) } }, testFiles: {} }));

        caits(folder, "mutation");

        expect(JSON.parse(readFileSync(join(folder, KEPT), "utf8"))).toEqual({ files: { "src/a.ts": { mutants: [{ status: "Killed" }, { status: "Timeout" }, { status: "CompileError" }] } }, testFiles: {} });
      });

      test("runs every mutant again when it kept results that no run of the command wrote", () => {
        const folder = projectWithStryker(0, reportOf("Killed"), { config: incremental });
        keep(folder);

        expect(caits(folder, "mutation").stdout).toContain("stryker run quality/stryker.config.mjs --force\n");
      });

      test("keeps the key of the dependencies and of the configuration only after a run that ends with its report", () => {
        const folder = projectWithStryker(2, undefined, { config: incremental });
        caits(folder, "mutation");

        expect(existsSync(join(folder, `${KEPT}.key`))).toBe(false);
      });

      test("without incremental mode, keeps nothing", () => {
        const folder = projectWithStryker(0, reportOf("Killed"));
        keep(folder);

        expect(caits(folder, "mutation").stdout).toContain("stryker run quality/stryker.config.mjs\n");
        expect(existsSync(join(folder, `${KEPT}.key`))).toBe(false);
      });
    });

    /** A mutant not judged, with the reason that Stryker gives for an error outside the tests: each test file that failed to load, then the other errors. */
    const outside = (...lines: string[]) => ({ status: "RuntimeError", statusReason: `An error occurred outside of a test run: ${lines.join("\n")}` });

    test("counts as killed a mutant whose test files failed to load, and nothing else: its code throws as soon as a test imports it, every time", () => {
      const folder = projectWithStryker(0, reportOf("Killed", outside("/app/src/a.test.ts: Invalid language tag: ", "/app/src/b.spec.mjs: StrykerJS: Test file execution failed")));

      const { status, stdout } = caits(folder, "mutation");

      expect(status).toBe(0);
      expect(stdout).toContain("Mutation score: 100.0%  (2 killed of 2 valid mutants)\n");
      expect(stdout).not.toContain("not judged");
      const killed = {
        status: "Killed",
        statusReason: "The test files that import its code failed to load. An error occurred outside of a test run: /app/src/a.test.ts: Invalid language tag: \n/app/src/b.spec.mjs: StrykerJS: Test file execution failed"
      };
      expect(JSON.parse(readFileSync(join(folder, REPORT), "utf8"))).toEqual(reportOf("Killed", killed));
      expect(readFileSync(join(folder, PAGE), "utf8")).toContain(pageOf(reportOf("Killed", killed)));
    });

    test("leaves not judged a mutant whose tests ended in another error: after the tests, in a message on more lines, in a file that is not a test", () => {
      const folder = projectWithStryker(0, reportOf(
        outside("/app/src/a.test.ts: Invalid language tag: ", "Error: write after end"),
        outside("Error: write after end, in /app/src/a.test.ts: the stream closed"),
        outside("/app/src/a.test.ts: the first line of a message", "and its second line"),
        outside("/app/src/a.ts: Invalid language tag: "),
        { status: "RuntimeError", statusReason: "/app/src/a.test.ts: Invalid language tag: " },
        { status: "RuntimeError" }
      ));

      const { status, stdout } = caits(folder, "mutation");

      expect(status).toBe(1);
      expect(stdout).toContain("Mutation score: 0.0%  (0 killed of 6 valid mutants)\n");
      expect(stdout).toContain("6 mutants are not judged");
    });

    test("gives the tests a temporary folder of its own, which goes away at its end, with what a stopped test left in it", () => {
      const temporary = newFolder();
      vi.stubEnv("TMPDIR", temporary);
      try {
        const { stdout } = caits(projectWithStryker(0, reportOf("Killed")), "mutation");

        const folder = /^temporary (.+)$/m.exec(stdout)?.[1] ?? "";
        expect(folder.startsWith(join(temporary, "caits-mutation-"))).toBe(true);
        expect(existsSync(folder)).toBe(false);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    test("at its start, removes the temporary folders of the runs that stopped before their end", () => {
      const folder = projectWithStryker(0, reportOf("Killed"));
      const temporary = newFolder();
      const stopped = spawnSync(process.execPath, ["-e", ""]).pid;
      for (const run of [`caits-mutation-${stopped}-last`, `caits-mutation-${process.pid}-running`, "other"]) mkdirSync(join(temporary, run));
      vi.stubEnv("TMPDIR", temporary);
      try {
        expect(caits(folder, "mutation").status).toBe(0);
      } finally {
        vi.unstubAllEnvs();
      }

      const left = readdirSync(temporary);
      expect(left.filter(entry => entry.startsWith("caits-mutation-"))).toEqual([`caits-mutation-${process.pid}-running`]);
      expect(left).toContain("other");
    });

    test("at its start, leaves the temporary folder of a stopped run that it may not remove, as that of another user, and removes the others, whatever the order in which it finds them", () => {
      const folder = projectWithStryker(0, reportOf("Killed"));
      const temporary = newFolder();
      const stopped = spawnSync(process.execPath, ["-e", ""]).pid;
      const orphan = (name: string) => join(temporary, `caits-mutation-${stopped}-${name}`);
      const locked = orphan("locked");
      // In the order of the names and in the order of creation, from each end, a folder to remove comes after the locked folder.
      for (const run of [orphan("a"), locked, orphan("z")]) mkdirSync(run);
      writeFileSync(join(locked, "left"), "");
      chmodSync(locked, 0o500);
      vi.stubEnv("TMPDIR", temporary);
      try {
        expect(caits(folder, "mutation").status).toBe(0);
      } finally {
        vi.unstubAllEnvs();
        chmodSync(locked, 0o700);
      }

      expect(readdirSync(temporary)).toEqual([`caits-mutation-${stopped}-locked`]);
    });

    test("without code to mutate, as in a new project, runs no Stryker, which would warn, and passes", () => {
      const folder = projectWithStryker(0, reportOf("Killed"), { config: "export default { mutate: [] };\n" });

      const { status, stdout } = caits(folder, "mutation");

      expect(status).toBe(0);
      expect(stdout).toBe("No file matches mutate in quality/stryker.config.mjs: the mutation tests have no code to change yet.\n");
    });

    test("gives its options to Stryker", () => {
      const { stdout } = caits(projectWithStryker(0, reportOf("Killed")), "mutation", "--concurrency", "2");

      expect(stdout).toContain("stryker run quality/stryker.config.mjs --concurrency 2\n");
    });

    /** A project whose .env file gives MUTATION_CONCURRENCY=6. */
    function projectWithConcurrency6() {
      const folder = projectWithStryker(0, reportOf("Killed"));
      writeFileSync(join(folder, ".env"), "MUTATION_CONCURRENCY=6\n");
      return folder;
    }

    test("gives Stryker the number of processes of MUTATION_CONCURRENCY, in the .env file of the project, before its options: they win over it", () => {
      expect(caits(projectWithConcurrency6(), "mutation", "--concurrency", "2").stdout).toContain("stryker run quality/stryker.config.mjs --concurrency 6 --concurrency 2\n");
    });

    test("a MUTATION_CONCURRENCY of the environment wins over the .env file of the project", () => {
      expect(run(false, projectWithConcurrency6(), ["mutation"], { MUTATION_CONCURRENCY: "25%" }).stdout).toContain("stryker run quality/stryker.config.mjs --concurrency 25%\n");
    });

    test("a MUTATION_CONCURRENCY that is neither a number nor a share of the cores stops the command before Stryker, which names the variable and where it is", () => {
      const folder = projectWithStryker(0, reportOf("Killed"));

      const { status, stdout, stderr } = run(false, folder, ["mutation"], { MUTATION_CONCURRENCY: "all" });

      expect(status).toBe(1);
      expect(stdout).not.toContain("stryker run");
      expect(stderr).toContain('MUTATION_CONCURRENCY is "all" in the environment: it is a number of processes from 1, or a share of the cores of the processor from 1% to 100%.\n');
    });

    test("when Stryker cannot start, stops, and says why", () => {
      const { status, stderr } = run(false, projectWithStryker(0, reportOf("Killed")), ["mutation"], { PATH: newFolder() });

      expect(status).toBe(1);
      expect(stderr).toContain("\nspawn npx ENOENT\n");
    });

    test("when Stryker stops before its report, shows no summary, not even that of the run before, and fails", () => {
      const folder = projectWithStryker(2);
      mkdirSync(join(folder, "reports/mutation"), { recursive: true });
      writeFileSync(join(folder, REPORT), JSON.stringify(reportOf("Killed")));

      const { status, stdout } = caits(folder, "mutation");

      expect(status).toBe(2);
      expect(stdout).not.toContain("Mutation score");
      expect(existsSync(join(folder, REPORT))).toBe(false);
    });

    test("without quality/stryker.config.mjs, says how to write it, and runs nothing", () => {
      const folder = projectWithStryker(0, reportOf("Killed"));
      rmSync(join(folder, "quality/stryker.config.mjs"));

      const { status, stdout, stderr } = caits(folder, "mutation");

      expect(status).toBe(1);
      expect(stderr).toContain("quality/stryker.config.mjs is missing: it gives the configuration of the mutation tests. Run `npx caits init .` to write it.\n");
      expect(stdout).not.toContain("stryker run");
    });
  });

  test("mutation-summary: without the report of the mutation tests, says how to get it", () => {
    const folder = newFolder();
    mkdirSync(join(folder, "quality/caits"), { recursive: true });

    const { status, stderr } = caits(folder, "mutation-summary");

    expect(status).toBe(1);
    expect(stderr).toContain("reports/mutation/mutation.json is missing: run the mutation tests first (npm run test:mutation).\n");
    expect(stderr).not.toMatch(/\n +at /);
    expect(existsSync(join(folder, "reports"))).toBe(false);
  });
});
