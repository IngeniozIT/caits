// The variables that the commands of CAITS (bin/caits.js) and `npm start` (entry.ts) read in the file of variables of a project; the ports
// of an app, for the configuration of a project too (@ingenioz-it/caits/server/ports, whose types are in ports.types.d.ts); and the address
// where its servers listen.
// JavaScript, not TypeScript: the commands load it with Node, which strips no types in node_modules, where a project installs the kernel.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/**
 * The ports of an app, with their defaults: that of its server (`npm run dev`, `npm start`), and that which sends the changes of the code
 * to the browser (`npm run dev`). The servers of the end-to-end tests take any free port.
 */
export const PORTS = Object.freeze({ PORT: 3000, HMR_PORT: 24678 });

/**
 * The address where the servers of an app listen: every IPv4 address. Under WSL, Windows gets a socket on every address ([::]) only on
 * [::1], and Docker Desktop reaches the computer (host.docker.internal) on 127.0.0.1: a proxy in Docker, as Caddy, would not reach them.
 */
export const ADDRESS = "0.0.0.0";

/** @typedef {keyof typeof PORTS} PortName */
/** @typedef {PortName | "MUTATION_CONCURRENCY" | "ENVIRONMENT"} Variable */

/** The file of variables of a command that gives none with --env: .env, in the folder where it runs. */
export const ENV_FILE = ".env";

/** Whether a text is a whole number from the lowest port to 65535. */
const isPort = (/** @type {string} */ value, /** @type {number} */ lowest) => /^\d+$/.test(value) && Number(value) >= lowest && Number(value) <= 65535;

/**
 * The rule of each variable that a command reads: the rule that a value breaks, or nothing. The port of the server may be 0, for any free
 * port, as the server takes it; the other is that of a server that a tool reaches. The processes of the mutation tests are a number from
 * 1, or a share of the cores of the processor from 1% to 100%, as Stryker reads them. The environment of the backend is any name: the
 * di.ts of the app compare it (`container.inEnvironment`).
 * @type {Record<Variable, (value: string) => string | undefined>}
 */
const RULES = {
  PORT: value => isPort(value, 0) ? undefined : "a port is a whole number from 0 to 65535, 0 for any free port",
  HMR_PORT: value => isPort(value, 1) ? undefined : "a port is a whole number from 1 to 65535",
  MUTATION_CONCURRENCY: value => /^(?:[1-9]\d*|(?:100|[1-9]\d?)%)$/.test(value) ? undefined
    : "it is a number of processes from 1, or a share of the cores of the processor from 1% to 100%",
  ENVIRONMENT: () => undefined
};

/** A text without the mark of UTF-8 (BOM) that some editors write at its start. */
const withoutMark = (/** @type {string} */ text) => text.startsWith("\uFEFF") ? text.slice(1) : text;

/**
 * The variables of a file of variables: none without the file. A file that starts with the mark of UTF-8 (BOM), as some editors write
 * it, is read without it.
 * @param {string} file
 * @returns {Record<string, string | undefined>}
 */
export function envFileOf(file) {
  return existsSync(file) ? parseEnv(withoutMark(readFileSync(file, "utf8"))) : {};
}

/**
 * The file of variables that the arguments of a command give with --env (`--env .infra/dev.env`, or `--env=.infra/dev.env`), else
 * .env; and the other arguments, in their order. The file that --env gives must be there, and --env comes once.
 * @param {readonly string[]} args
 * @returns {{ file: string; rest: string[] }}
 */
export function envFileIn(args) {
  /** @type {string[]} */
  const rest = [];
  /** @type {string[]} */
  const files = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg.startsWith("--env=")) files.push(arg.slice("--env=".length));
    else if (arg !== "--env") rest.push(arg);
    else if (args[index + 1] === undefined || args[index + 1].startsWith("-")) throw new Error("The option --env needs a file of variables: --env .infra/dev.env.");
    else files.push(args[++index]);
  }
  if (files.length > 1) throw new Error(`The option --env comes once, not ${files.length} times: ${files.join(", ")}.`);
  const [file = ENV_FILE] = files;
  if (files.length === 1 && !existsSync(file)) throw new Error(`The file of variables ${file}, which --env gives, is missing.`);
  return { file, rest };
}

/**
 * The variables that a file of variables sets, and that the environment does not set itself: a variable of the environment wins over the
 * file, and an empty one counts as none.
 * @param {string} file
 * @param {Record<string, string | undefined>} [environment]
 * @returns {Record<string, string | undefined>}
 */
export function fileVariables(file, environment = process.env) {
  return Object.fromEntries(Object.entries(envFileOf(file)).filter(([name, value]) => value && !environment[name]));
}

/**
 * Gives the environment the variables that a file of variables sets, and that the environment does not set itself. Every variable of the
 * file goes to the environment: the container of the app reads those of the app. The command checks only the variables that it reads
 * itself: a value that breaks the rule of its variable is an error, which names the variable and where it is.
 * @param {string} file
 * @param {readonly Variable[]} names the variables that the command reads
 * @param {Record<string, string | undefined>} [environment]
 */
export function loadVariables(file, names, environment = process.env) {
  const written = fileVariables(file, environment);
  for (const name of names) {
    const [value, place] = environment[name] ? [environment[name], "the environment"] : [written[name], file];
    if (!value) continue;
    const broken = RULES[name](value);
    if (broken) throw new Error(`${name} is "${value}" in ${place}: ${broken}.`);
  }
  Object.assign(environment, written);
}

/**
 * The port of a variable: that of the environment, else its default.
 * @param {PortName} name
 * @param {Record<string, string | undefined>} [environment]
 * @returns {number}
 */
export const portOf = (name, environment = process.env) => Number(environment[name] || PORTS[name]);
