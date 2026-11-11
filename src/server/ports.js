// The ports of an app, for the commands of CAITS (bin/caits.js), for `npm start` (entry.ts), and for the configuration of a project
// (@ingenioz-it/caits/server/ports, whose types are in ports.types.d.ts); and the variables of the .env file of a project.
// JavaScript, not TypeScript: the commands load it with Node, which strips no types in node_modules, where a project installs the kernel.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

/**
 * The ports of an app, with their defaults: that of its server (`npm run dev`, `npm start`), and that which sends the changes of the code
 * to the browser (`npm run dev`). The servers of the end-to-end tests take any free port.
 */
export const PORTS = Object.freeze({ PORT: 3000, HMR_PORT: 24678 });

/** @typedef {keyof typeof PORTS} PortName */

/** The names of the ports of an app. */
export const PORT_NAMES = /** @type {readonly PortName[]} */ (Object.freeze(Object.keys(PORTS)));

/** The port of the server may be 0, for any free port, as the server takes it. The others are those of a server that a tool reaches. */
const LOWEST = /** @type {Record<PortName, number>} */ ({ PORT: 0, HMR_PORT: 1 });

/** A text without the mark of UTF-8 (BOM) that some editors write at its start. */
const withoutMark = (/** @type {string} */ text) => text.startsWith("\uFEFF") ? text.slice(1) : text;

/**
 * The variables of the .env file of a project: none without the file. A file that starts with the mark of UTF-8 (BOM), as some editors
 * write it, is read without it.
 * @param {string} folder the folder of the project
 * @returns {Record<string, string | undefined>}
 */
export function envFileOf(folder) {
  const file = join(folder, ".env");
  return existsSync(file) ? parseEnv(withoutMark(readFileSync(file, "utf8"))) : {};
}

/**
 * Gives the environment the ports that the .env file of a project sets, and that the environment does not set itself: a variable of the
 * environment wins over the file, and an empty one counts as none. It reads and checks only the ports that the command asks for. The
 * other variables of the file stay out: the tests run with the same environment on each computer. A port is a whole number from 1 to
 * 65535, PORT from 0: another value is an error, which names the variable and where it is. A file that starts with the mark of UTF-8
 * (BOM), as some editors write it, is read without it.
 * @param {string} folder the folder of the project
 * @param {readonly PortName[]} [names] the ports that the command reads: all by default
 * @param {Record<string, string | undefined>} [environment]
 */
export function loadPorts(folder, names = PORT_NAMES, environment = process.env) {
  const written = envFileOf(folder);
  for (const name of names) {
    const [value, place] = environment[name] ? [environment[name], "the environment"] : [written[name], ".env"];
    if (!value) continue;
    const lowest = LOWEST[name];
    if (!/^\d+$/.test(value) || Number(value) < lowest || Number(value) > 65535) {
      throw new Error(`${name} is "${value}" in ${place}: a port is a whole number from ${lowest} to 65535${lowest === 0 ? ", 0 for any free port" : ""}.`);
    }
    environment[name] = value;
  }
}

/**
 * The port of a variable: that of the environment, else its default.
 * @param {PortName} name
 * @param {Record<string, string | undefined>} [environment]
 * @returns {number}
 */
export const portOf = (name, environment = process.env) => Number(environment[name] || PORTS[name]);
