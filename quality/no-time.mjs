/** @import { Linter } from "eslint" */

/** Why a test that runs in the process reads no time. */
const NO_TIME = "a test that runs in the process waits for no time: flushPromises waits for the promises, and a FakeScheduler moves the time of the code that waits (@ingenioz-it/caits/testing/…); only the test of a real adapter, which meets another program, the disk or the network, waits for an event of it, with a limit";

/**
 * The rules of ESLint that keep the time of the computer out of a test that runs in the process.
 * @type {Record<"no-restricted-globals" | "no-restricted-properties" | "no-restricted-imports" | "no-restricted-syntax", Linter.RuleSeverityAndOptions>}
 */
export const NO_TIME_RULES = {
  "no-restricted-globals": ["error", ...["setTimeout", "setInterval", "setImmediate"].map(name => ({ name, message: NO_TIME }))],
  "no-restricted-properties": ["error", ...[["Date", "now"], ["performance", "now"]].map(([object, property]) => ({ object, property, message: NO_TIME }))],
  "no-restricted-imports": ["error", { paths: ["node:timers", "node:timers/promises", "timers", "timers/promises"].map(name => ({ name, message: NO_TIME })) }],
  "no-restricted-syntax": ["error", { selector: "NewExpression[callee.name='Date'][arguments.length=0], CallExpression[callee.name='Date']", message: NO_TIME }]
};
