// The ports of an app, for the commands of CAITS (bin/caits.js) and for `npm start` (entry.ts). JavaScript, not TypeScript: the commands
// load it with Node, which strips no types in node_modules, where a project installs the kernel.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

/**
 * The ports of an app, with their defaults: that of its server (`npm run dev`, `npm start`), that which sends the changes of the code to
 * the browser (`npm run dev`), and that of its server in the end-to-end tests (`npm run test:e2e`).
 */
export const PORTS = Object.freeze({ PORT: 3000, HMR_PORT: 24678, E2E_PORT: 4310 });

/** @typedef {keyof typeof PORTS} PortName */

/**
 * Gives the environment the ports that the .env file of a project sets, and that the environment does not set itself: a variable of the
 * environment wins over the file, and an empty one counts as none. The other variables of the file stay out: the tests run with the same
 * environment on each computer. A port is a whole number from 1 to 65535: another value is an error, which names the variable and where
 * it is.
 * @param {string} folder the folder of the project
 * @param {Record<string, string | undefined>} [environment]
 */
export function loadPorts(folder, environment = process.env) {
  const file = join(folder, ".env");
  const written = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  for (const name of /** @type {PortName[]} */ (Object.keys(PORTS))) {
    const [value, place] = environment[name] ? [environment[name], "the environment"] : [written[name], ".env"];
    if (!value) continue;
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) throw new Error(`${name} is "${value}" in ${place}: a port is a whole number from 1 to 65535.`);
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
