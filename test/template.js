// `npm run test:template`: makes two projects with the CAITS of this folder, as a user does, one empty and one with the example, then
// runs all the checks of each (`npm run check`, with the coverage and the mutation tests), and its development server. None of them may
// warn, and npm may report no vulnerability of their packages. It installs the packages: it needs the network, or the npm cache, and
// knows the vulnerabilities of the day. With --keep, the projects stay in the temporary folder.
// The example is the folder of its repository next to this one, ../caits-example, with its changes: clone IngeniozIT/caits-example there.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

const caits = join(import.meta.dirname, "..");
const example = join(caits, "../caits-example");
if (!existsSync(example)) throw new Error(`the example is not in ${example}: clone https://github.com/IngeniozIT/caits-example.git there`);
const folder = mkdtempSync(join(tmpdir(), "caits-template-"));
const projects = [{ name: "empty", options: [] }, { name: "example", options: ["--example-source", example] }];

/**
 * The checks of `npm run check`, one by one: `caits check` shows the output of a check only when it fails, and would hide its warnings. They
 * run first, as on a new project: Vite warns of some files only while Vitest has not kept their transforms.
 */
const CHECKS = ["typecheck", "lint:code", "lint:architecture", "test:coverage", "test:mutation", "test:e2e"];

/**
 * The ports of the projects, which their .env file gives: the test runs also while the developer runs a server, or the end-to-end tests,
 * of their own. The commands run without the ports of the environment, which would win over the file: an empty variable counts as none.
 */
const PORTS = { PORT: "4321", HMR_PORT: "24679", E2E_PORT: "4322" };
const WITHOUT_PORTS = { PORT: "", HMR_PORT: "", E2E_PORT: "" };

/**
 * Holds the default port of the end-to-end tests, 4310, while the checks run: `caits e2e` refuses a port in use, so the tests pass only on
 * the E2E_PORT of the .env file. When another program uses the port, it holds it already. Gives what lets it go.
 */
async function holdDefaultE2EPort() {
  const holder = createServer();
  await new Promise(resolve => {
    holder.once("error", resolve);
    holder.listen(4310, "127.0.0.1", () => resolve(undefined));
  });
  return () => holder.close(() => {});
}

/** A line that warns, of npm, Vite, Vitest, Stryker, Node or CAITS, or one where npm reports vulnerabilities of the packages. */
const WARNING = /\bwarn|deprecat|sourcemap for|[1-9]\d* (\w+ severity )?vulnerabilit/i;

/**
 * Fails when the output of a command warns: the projects that CAITS makes have nothing to fix.
 * @param {string} output
 * @param {string} what
 */
function expectNoWarning(output, what) {
  // Without the colors of a terminal, that a tool may write even in a pipe.
  const warnings = stripVTControlCharacters(output).split("\n").filter(line => WARNING.test(line));
  if (warnings.length > 0) throw new Error(`${what} warns:\n${warnings.join("\n")}`);
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 */
function run(command, args, cwd) {
  console.log(`\n> ${[command, ...args].join(" ")}`);
  const { status, stdout, stderr } = spawnSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...WITHOUT_PORTS } });
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  if (status !== 0) throw new Error(`failed: ${[command, ...args].join(" ")} (in ${cwd})`);
  expectNoWarning(`${stdout}\n${stderr}`, [command, ...args].join(" "));
}

/**
 * `npm run dev` keeps its pages after a build, which empties dist/, and after a change of the Vite configuration, which restarts Vite.
 * While the configuration has an error, the server keeps the configuration that it has.
 * The server uses the ports of the .env file of the project.
 * @param {string} app
 */
async function checkDevServer(app) {
  console.log("\n> npm run dev: the pages after a build, after a change of the configuration, and while it has an error");
  const page = `http://127.0.0.1:${PORTS.PORT}/`;
  const server = spawn("npm", ["run", "dev"], { cwd: app, detached: true, env: { ...process.env, ...WITHOUT_PORTS } });
  let output = "";
  server.stdout.on("data", chunk => { output += chunk; });
  server.stderr.on("data", chunk => { output += chunk; });
  /** @param {(output: string) => boolean} done @param {string} what */
  const waitFor = async (done, what) => {
    for (const end = Date.now() + 60_000; !done(output); await new Promise(resolve => setTimeout(resolve, 200))) {
      if (Date.now() > end) throw new Error(`the development server did not ${what}:\n${output}`);
    }
  };
  /** @param {string} step @param {string} [text] */
  const expectPage = async (step, text) => {
    for (const end = Date.now() + 30_000; ;) {
      const response = await fetch(page).catch(() => undefined);
      const body = await response?.text();
      if (response?.status === 200 && (!text || body?.includes(text))) return;
      if (Date.now() > end) throw new Error(`${step}: the development server answers ${response?.status ?? "nothing"} to ${page}\n${output}`);
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  };
  const listenings = () => output.split("Server listening at").length - 1;
  try {
    await waitFor(() => listenings() === 1, "start");
    await expectPage("at the start");
    run("npm", ["run", "build"], app);
    // A change of a page makes the server read its files again: the page shows the change.
    appendFileSync(join(app, "src/routes/_frontend/+page.marko"), "\n<p>after the build</p>\n");
    await expectPage("after a build", "after the build");
    const configuration = join(app, "quality/vite.config.ts");
    const valid = readFileSync(configuration, "utf8");
    appendFileSync(configuration, "\n// changed\n");
    await waitFor(() => listenings() === 2 || output.includes("server restarted"), "restart");
    await expectPage("after a change of the configuration");
    appendFileSync(configuration, "\nexport const broken = ;\n");
    await waitFor(() => output.includes("does not load"), "refuse the configuration with an error");
    await expectPage("while the configuration has an error");
    writeFileSync(configuration, valid);
    await waitFor(() => listenings() === 3, "restart after the correction of the configuration");
    await expectPage("after the correction of the configuration");
    expectNoWarning(output, "npm run dev");
    console.log("The development server keeps its pages, and warns of nothing.");
  } finally {
    // The server has a process group of its own (detached): npm, and the node of the server. Without a pid, the spawn failed. A server
    // that stopped already has no group: the kill fails, and the test shows the error of the check.
    try {
      if (server.pid) process.kill(-server.pid);
    } catch {
      // The server stopped already.
    }
  }
}

const letGo = await holdDefaultE2EPort();
try {
  run("npm", ["pack", "--pack-destination", folder], caits);
  const tarball = join(folder, readdirSync(folder).find(name => name.endsWith(".tgz")) ?? "");
  for (const { name, options } of projects) {
    const app = join(folder, name);
    run("node", [join(caits, "bin/caits.js"), "init", app, "--caits", `file:${tarball}`, ...options], folder);
    // The .env of the project: its .env.example, with the ports of the test.
    const example = readFileSync(join(app, ".env.example"), "utf8");
    writeFileSync(join(app, ".env"), example.replace(/^(\w+)=.*$/gm, (_, /** @type {keyof typeof PORTS} */ name) => `${name}=${PORTS[name]}`));
    for (const check of CHECKS) run("npm", ["run", check], app);
    run("npm", ["run", "check"], app);
    await checkDevServer(app);
  }
  console.log(`\nThe projects that CAITS makes pass all their checks, and warn of nothing.`);
} finally {
  letGo();
  if (process.argv.includes("--keep")) console.log(`The projects are in ${folder}`);
  else rmSync(folder, { recursive: true, force: true });
}
