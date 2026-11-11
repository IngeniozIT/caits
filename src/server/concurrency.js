// How many processes test the mutants at once, for `caits mutation` (quality/mutation.mjs). JavaScript, not TypeScript: the command
// loads it with Node, which strips no types in node_modules, where a project installs CAITS.
import { envFileOf } from "./ports.js";

/** The variable of the environment, or of the .env file of a project, that gives how many processes test the mutants at once. */
export const CONCURRENCY = "MUTATION_CONCURRENCY";

/** A number of processes from 1, or a share of the cores of the processor from 1% to 100%, as Stryker reads them. */
const VALID = /^(?:[1-9]\d*|(?:100|[1-9]\d?)%)$/;

/**
 * How many processes test the mutants at once: what the environment gives, else the .env file of the project, as Stryker reads it. A
 * variable of the environment wins over the file, and an empty one counts as none. Without it, Stryker takes the number of its
 * configuration. A value that is neither a number from 1 nor a share from 1% to 100% is an error, which names the variable and where it is.
 * @param {string} folder the folder of the project
 * @param {Record<string, string | undefined>} [environment]
 * @returns {string | undefined} a number of processes (8), or a share of the cores (50%)
 */
export function concurrencyOf(folder, environment = process.env) {
  const [value, place] = environment[CONCURRENCY] ? [environment[CONCURRENCY], "the environment"] : [envFileOf(folder)[CONCURRENCY], ".env"];
  if (!value) return undefined;
  if (!VALID.test(value)) throw new Error(`${CONCURRENCY} is "${value}" in ${place}: it is a number of processes from 1, or a share of the cores of the processor from 1% to 100%.`);
  return value;
}
