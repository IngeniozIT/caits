#!/usr/bin/env node
// The command of CAITS. Without installing CAITS first: npx @ingenioz-it/caits init my-app
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { commandOf, painterOf } from "../quality/terminal.mjs";
import { ENV_FILE, envFileIn, loadVariables, portOf } from "../src/server/ports.js";
import { defaultsVersions, DEFAULTS_FOLDER, EXAMPLE_SOURCE, init, install, missingPackages, otherVersions, SOURCE, update, updatePackage, VERSION } from "./init.js";

const USAGE = `Usage: caits <command>

  init [folder]        Makes a CAITS project in the folder, or adds CAITS to the project in it (the current folder if you give
                       none: it must have a package.json). It writes only the files that the project does not have, and adds to
                       package.json only the values that it does not have. Then it installs the packages and the browser of the
                       end-to-end tests.
    --example          Write a small app instead of an empty page: a menu, and a page where the user adds, edits and removes
                       messages, which the backend keeps in tmp/messages.json. Each layer and each kind of test is there. The
                       app is not in CAITS: git gets it from ${EXAMPLE_SOURCE}
    --example-source <source>
                       Write the example of this source: a git repository, with # and a tag or a branch, or a folder.
    --caits <source>   Where npm gets CAITS. Default: ${SOURCE}
    --no-install       Write the files, but install nothing.
  update               Writes the defaults of the installed CAITS in ${DEFAULTS_FOLDER}/. Run it after you install another version.
  dev                  Starts the development server, in a process of its own: a new one once the backend or the Vite configuration
                       changed, and, after an error, at the next change in src/ or quality/.
  check <script>…      Runs the npm scripts of the checks at once. Shows the output of the checks that fail, and only theirs.
                       --then starts a step: its checks run once those before passed, and not at all when one failed.
  architecture         Checks the rules of quality/architecture.mjs.
  typecheck            Checks the types of the project and of its Marko templates (mtc), every file at each run: the Marko type check
                       keeps its results, and checks nothing when no file of the project changed, even when a package changed.
  e2e                  Builds the app in node_modules/.caits/e2e, then runs the end-to-end tests on that build: a server for
                       each worker of Playwright, on a free port, whose backend boots at the first request of each test. The build
                       of dist/, which npm start serves, stays as it is. A project without end-to-end tests passes.
  mutation             Runs the mutation tests (Stryker), then gives the score of each file, the mutants that survived, and those
                       that the clock stopped. Stryker tests again only the mutants whose code or tests changed, and those that it
                       did not kill; all of them when the dependencies or the configuration changed, or with --force. Its exit
                       code is that of Stryker, or 1 when a mutant is not judged (its tests ended in an error that is not a failed
                       test).
  mutation-summary     Gives the mutation score of each file (--survivors: the mutants that survived, those not judged, and those
                       that the clock stopped).

  --help, -h           Shows this help, also after a command (caits init --help).
  --version            Shows the version of CAITS.

\`caits dev\`, \`caits e2e\` and \`caits mutation\` read the variables of a file of variables, when the environment does not give them:
that of --env <file> (--env .infra/dev.env), else the .env file of the project. The app gets every variable of the file: a di.ts reads
one with container.env("NAME"). ENVIRONMENT, the environment of the backend, must be set: a di.ts gives the entries of one with
container.inEnvironment. \`caits dev\` reads PORT too, the port of the app (3000; 0 for any free port), and HMR_PORT, the port that sends
the changes of the code to the browser (24678); the variables of \`caits e2e\` go to the servers of the tests; \`caits mutation\` reads
MUTATION_CONCURRENCY, how many processes test the mutants at once: a number (8), or a share of the cores of the processor (50%, by
default). \`npm start\` reads its variables with --env too (node dist/index.mjs --env .infra/prod.env). \`caits dev\` reads them when it
starts: after a change of the file, start it again. The tests of Vitest read .infra/test.env.`;

/**
 * The commands that run a tool of quality/, whose code is in the folder quality/ of CAITS, and the variables that each one checks in its
 * file of variables (--env, else .env): the others go to the environment as they are, for the app. A command without variables reads
 * no file, and its --env goes to its tool.
 * @type {Map<string, readonly import("../src/server/ports.js").Variable[]>}
 */
const TOOLS = new Map([
  ["dev", ["PORT", "HMR_PORT", "ENVIRONMENT"]], ["check", []], ["architecture", []], ["e2e", ["ENVIRONMENT"]], ["mutation", ["MUTATION_CONCURRENCY"]], ["mutation-summary", []], ["typecheck", []]
]);

/** The options of `caits init`. */
const INIT_OPTIONS = /** @type {const} */ ({ caits: { type: "string" }, example: { type: "boolean" }, "example-source": { type: "string" }, "no-install": { type: "boolean" } });

/** A command, an option or an argument that CAITS does not take: CAITS says why, then where to read the usage. */
class UsageError extends Error {}

/** @type {(count: number, noun: string) => string} */
const count = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** A folder as the shell reads it: in quotes when it has a space or another special character. */
const shellQuote = (/** @type {string} */ text) => /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;

/** The painters of the output and of the errors: they color in a terminal only. */
const paint = painterOf(process.stdout);
const paintError = painterOf(process.stderr);

const [command, ...rest] = process.argv.slice(2);

try {
  const status = await main(command, rest);
  if (typeof status === "number") process.exitCode = status;
} catch (error) {
  // A known problem has a message that tells what to do: the stack of the code of CAITS does not help.
  console.error(paintError("red", String(error instanceof Error ? error.message : error)));
  if (error instanceof UsageError) console.error(paintError("dim", "Run `caits --help`."));
  process.exitCode = 1;
}

/**
 * Runs a command. Gives its exit code, or nothing when it keeps running (the development server).
 * @param {string | undefined} command
 * @param {string[]} args
 * @returns {Promise<number | void>}
 */
async function main(command, args) {
  if (command === undefined) {
    console.error(USAGE);
    return 1;
  }
  if (command === "--version") {
    console.log(VERSION);
    return 0;
  }
  if ([command, ...args].some(arg => arg === "--help" || arg === "-h")) {
    console.log(USAGE);
    return 0;
  }
  if (command === "init") return runInit(args);
  if (command === "update") return runUpdate(args);
  const variables = TOOLS.get(command);
  if (variables) {
    const { file, rest } = variables.length > 0 ? envFileIn(args) : { file: ENV_FILE, rest: args };
    loadVariables(file, variables);
    warnOfOldDefaults(process.cwd());
    // The tools load Vite, Marko and the other packages of the project: only the command that runs imports its code.
    const tool = /** @type {{ run: (args: string[]) => Promise<number | void> }} */ (await importTool(command));
    return tool.run(rest);
  }
  throw new UsageError(command.startsWith("-") ? `Unknown option: ${command}.` : `Unknown command: ${command}.`);
}

/**
 * @param {string} name
 * @returns {Promise<unknown>}
 */
function importTool(name) {
  return import(new URL(`../quality/${name}.mjs`, import.meta.url).href);
}

/**
 * The options and the other arguments of a command. An option that the command does not know, an option without its value, or with
 * a value that it does not take, is a UsageError.
 * @param {string[]} args
 * @param {Record<string, { type: "string" | "boolean" }>} options
 */
function parseOptions(args, options) {
  const { values, positionals, tokens } = parseArgs({ args, options, allowPositionals: true, strict: false, tokens: true });
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    const type = options[token.name]?.type;
    if (!type) throw new UsageError(`Unknown option: ${token.rawName}.`);
    const value = token.inlineValue ? token.value : token.value?.startsWith("-") ? undefined : token.value;
    if (type === "string" && value === undefined) throw new UsageError(`The option ${token.rawName} needs a value: ${token.rawName} <value>.`);
    if (type === "boolean" && token.value !== undefined) throw new UsageError(`The option ${token.rawName} takes no value.`);
  }
  return { values, positionals };
}

/**
 * `caits init [folder]`.
 * @param {string[]} args
 * @returns {number}
 */
function runInit(args) {
  const { values, positionals } = parseOptions(args, INIT_OPTIONS);
  const options = /** @type {{ caits?: string; example?: boolean; "example-source"?: string; "no-install"?: boolean }} */ (values);
  if (positionals.length > 1) throw new UsageError(`init takes one folder, not ${positionals.length}: ${positionals.join(" ")}.`);
  if (positionals.length === 0 && !existsSync("package.json")) {
    console.error(paintError("red", "This folder has no package.json. Give the folder of the new project (`caits init my-app`), or `caits init .` to use this folder."));
    return 1;
  }
  const root = resolve(positionals[0] ?? ".");
  const example = options["example-source"] ?? (options.example ? EXAMPLE_SOURCE : undefined);
  const withInstall = !options["no-install"];
  console.log(`CAITS ${VERSION}: ${root}\n`);
  if (example) console.log(`The example: ${example}\n`);
  const { written, kept, ignored, values: keptValues } = init(root, options.caits, { example });
  console.log(paint("green", `Wrote ${count(written.length, "file")}. CAITS owns those of ${DEFAULTS_FOLDER}/: the others are yours.`));
  if (kept.length > 0) {
    console.log(`Kept ${count(kept.length, "file")} that the project has already: ${kept.join(", ")}.`);
    console.log("  Compare them with those of node_modules/@ingenioz-it/caits/template/project/ (without the dot at the start of the name).");
  }
  if (ignored.length > 0) console.log(`Added to .gitignore: ${ignored.join(" ")}`);
  if (keptValues.length > 0) {
    console.log("Kept the values that package.json has already:");
    for (const { key, project, caits } of keptValues) console.log(`  ${key}: ${JSON.stringify(project)} (CAITS: ${JSON.stringify(caits)})`);
  }

  const cd = relative(process.cwd(), root);
  const steps = [...(cd ? [`cd ${shellQuote(cd)}`] : []), ...(withInstall ? [] : ["npm install", "npx playwright install chromium"])];
  if (withInstall && !install(root)) {
    console.error(`\n${paintError("red", "The installation failed. Correct the problem, then run the same command again: it keeps the files that it wrote.")}`);
    return 1;
  }
  console.log(`\n${paint("bold", "Next:")}`);
  for (const step of [...steps, `npm run dev      starts the app ${placeOf(root)}`, "npm run check    runs all the checks"]) console.log(`  ${commandOf(step, paint)}`);
  return 0;
}

/**
 * Where `npm run dev` serves the app: on the port that the environment gives, or the file of variables of dev, .infra/dev.env.
 * @param {string} root
 */
function placeOf(root) {
  const environment = { ...process.env };
  loadVariables(join(root, ".infra/dev.env"), ["PORT"], environment);
  const port = portOf("PORT", environment);
  return port === 0 ? "on a free port, which it gives" : `on http://localhost:${port}`;
}

/**
 * `caits update`.
 * @param {string[]} args
 * @returns {number}
 */
function runUpdate(args) {
  if (args.length > 0) throw new UsageError(`update takes no argument: ${args.join(" ")}.`);
  const written = update(process.cwd());
  console.log(paint("green", `CAITS ${VERSION}: wrote ${count(written.length, "file")} in ${DEFAULTS_FOLDER}/.`));
  printPackageUpdate(updatePackage(process.cwd()));
  printOtherVersions(process.cwd());
  printMissingPackages(process.cwd());
  return 0;
}

/** @param {string} root */
function printOtherVersions(root) {
  const others = otherVersions(root);
  if (others.length === 0) return;
  console.log(paint("yellow", `CAITS ${VERSION} suggests other versions of these packages. Change them in package.json if you agree:`));
  for (const { key, project, caits } of others) console.log(`  ${key}: ${JSON.stringify(project)} (CAITS suggests ${JSON.stringify(caits)})`);
}

/** @param {string} root */
function printMissingPackages(root) {
  const { dependencies, devDependencies } = missingPackages(root);
  if (dependencies.length + devDependencies.length === 0) return;
  console.log(paint("yellow", `CAITS ${VERSION} needs packages that package.json does not have. Add them:`));
  /** @param {string[]} names */
  const quoted = names => names.map(name => `"${name}"`).join(" ");
  if (dependencies.length > 0) console.log(`  ${paint("cyan", `npm install ${quoted(dependencies)}`)}`);
  if (devDependencies.length > 0) console.log(`  ${paint("cyan", `npm install --save-dev ${quoted(devDependencies)}`)}`);
}

/**
 * What `caits update` changed in package.json: the values that it added, the scripts of a former CAITS that it replaced or removed.
 * npm reads the overrides and the install scripts that it allows when it installs: an update that adds one asks for npm install.
 * @param {import("./init.js").PackageUpdate} changes
 */
function printPackageUpdate({ added, replaced, removed }) {
  const names = [...added.map(({ key, name }) => name === undefined ? key : `${key}.${name}`), ...replaced.map(name => `scripts.${name}`)];
  if (names.length + removed.length === 0) return;
  console.log(paint("green", `CAITS ${VERSION}: updated package.json.`));
  if (names.length > 0) console.log(`  Wrote ${names.join(", ")}.`);
  if (removed.length > 0) console.log(`  Removed ${removed.map(name => `scripts.${name}`).join(", ")}, which CAITS gives no more.`);
  if (added.some(({ key }) => key === "overrides" || key === "allowScripts")) console.log(`  npm reads the overrides and allowScripts when it installs: run ${paint("cyan", "npm install")}.`);
}

/** @param {string} root */
function warnOfOldDefaults(root) {
  const versions = defaultsVersions(root);
  if (versions.length === 1 && versions[0] === VERSION) return;
  const from = versions.length === 0 ? "is missing" : `comes from CAITS ${versions.join(", ")}`;
  console.warn(`${paintError("yellow", "Warning:")} ${DEFAULTS_FOLDER}/ ${from}, but CAITS ${VERSION} is installed. Run \`npx caits update\`.\n`);
}
