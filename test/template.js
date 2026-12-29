// `npm run test:template`: makes two projects with the CAITS of this folder, as a user does, one empty and one with the example, then
// runs all the checks of each (`npm run check`, with the coverage and the mutation tests), and its development server. None of them may
// warn, and npm may report no vulnerability of their packages. It installs the packages: it needs the network, or the npm cache, and
// knows the vulnerabilities of the day. With --keep, the projects stay in the temporary folder.
// The example is the folder of its repository next to this one, ../caits-example, with its changes: clone IngeniozIT/caits-example there.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

const caits = join(import.meta.dirname, "..");
const example = join(caits, "../caits-example");
/** A context and a route that the test adds to a project with a backend: the route opens a stream, which an event controller ends. */
const streamFixture = join(import.meta.dirname, "dev-stream");
if (!existsSync(example)) throw new Error(`the example is not in ${example}: clone https://github.com/IngeniozIT/caits-example.git there`);
const folder = mkdtempSync(join(tmpdir(), "caits-template-"));
/** The projects, and a file of the backend of each project that has one. */
const projects = [
  { name: "empty", options: [], backend: undefined },
  { name: "example", options: ["--example-source", example], backend: "src/backend/messages/di.ts" }
];

/**
 * The checks of `npm run check`, one by one: `caits check` shows the output of a check only when it fails, and would hide its warnings. They
 * run first, as on a new project: Vite warns of some files only while Vitest has not kept their transforms.
 */
const CHECKS = ["typecheck", "lint:code", "lint:architecture", "test:coverage", "test:mutation", "test:e2e"];

/**
 * The ports of the projects, which their file .infra/dev.env gives: the test runs also while the developer runs a server of their own.
 * The servers of the end-to-end tests take any free port. The commands run without the ports and the environment of the shell, which
 * would win over the files: an empty variable counts as none.
 */
const PORTS = { PORT: "4321", HMR_PORT: "24679" };
const WITHOUT_PORTS = { PORT: "", HMR_PORT: "", ENVIRONMENT: "" };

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
 * A change of the backend starts a new process of the server. An error of the backend stops the server, until the next change.
 * The server uses the ports of the file .infra/dev.env of the project. The page opens its live reload at its own host.
 * A route and the event controllers use the backend that the server booted: a stream that a route opens gets the end that an event
 * controller writes.
 * @param {string} app
 * @param {string | undefined} backend a file of the backend of the project, if it has one
 */
async function checkDevServer(app, backend) {
  console.log("\n> npm run dev: the pages after a build, after a change of the configuration or of the backend, and while they have an error");
  const page = `http://127.0.0.1:${PORTS.PORT}/`;
  if (backend) cpSync(join(streamFixture, "src"), join(app, "src"), { recursive: true });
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
  const expectStreamToEnd = async () => {
    const stream = `${page}api/ping`;
    const body = await fetch(stream, { signal: AbortSignal.timeout(10_000) }).then(response => response.text()).catch(() => undefined);
    if (!body?.includes("event: pinged")) throw new Error(`the stream of ${stream} does not get the end that the event controller writes:\n${body ?? "it did not end"}\n${output}`);
  };
  const listenings = () => output.split("Server listening at").length - 1;
  try {
    await waitFor(() => listenings() === 1, "start");
    await expectPage("at the start");
    if (backend) await expectStreamToEnd();
    const client = await (await fetch(`${page}@vite/client`)).text();
    if (client.includes("0.0.0.0")) throw new Error(`the page opens its live reload at 0.0.0.0, which a browser does not reach:\n${/const socketHost = .*/.exec(client)?.[0]}`);
    await new Promise((resolve, reject) => {
      const ping = new WebSocket(`ws://127.0.0.1:${PORTS.HMR_PORT}/`, "vite-ping");
      ping.onopen = () => { ping.close(); resolve(undefined); };
      ping.onerror = () => { reject(new Error(`the live reload does not answer on 127.0.0.1:${PORTS.HMR_PORT}:\n${output}`)); };
    });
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
    if (backend) {
      const file = join(app, backend);
      const code = readFileSync(file, "utf8");
      appendFileSync(file, "\n// changed\n");
      await waitFor(() => listenings() === 4, "start a new process after a change of the backend");
      await expectPage("after a change of the backend");
      appendFileSync(file, "\nexport const broken = ;\n");
      await waitFor(() => output.includes("starts again at the next change"), "stop on an error of the backend");
      if (await fetch(page).then(() => true, () => false)) throw new Error(`a server answers while the backend has an error:\n${output}`);
      writeFileSync(file, code);
      await waitFor(() => listenings() === 5, "start again after the correction of the backend");
      await expectPage("after the correction of the backend");
    }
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

try {
  run("npm", ["pack", "--pack-destination", folder], caits);
  const tarball = join(folder, readdirSync(folder).find(name => name.endsWith(".tgz")) ?? "");
  for (const { name, options, backend } of projects) {
    const app = join(folder, name);
    run("node", [join(caits, "bin/caits.js"), "init", app, "--caits", `file:${tarball}`, ...options], folder);
    // The file of variables of dev in the project, with the ports of the test; its other settings keep their defaults.
    const dev = join(app, ".infra/dev.env");
    const ports = new RegExp(`^(${Object.keys(PORTS).join("|")})=.*$`, "gm");
    writeFileSync(dev, readFileSync(dev, "utf8").replace(ports, (_, /** @type {keyof typeof PORTS} */ name) => `${name}=${PORTS[name]}`));
    for (const check of CHECKS) run("npm", ["run", check], app);
    run("npm", ["run", "check"], app);
    await checkDevServer(app, backend);
  }
  console.log(`\nThe projects that CAITS makes pass all their checks, and warn of nothing.`);
} finally {
  if (process.argv.includes("--keep")) console.log(`The projects are in ${folder}`);
  else rmSync(folder, { recursive: true, force: true });
}
