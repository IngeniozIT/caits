// The `test` of the end-to-end tests (@ingenioz-it/caits/testing/e2e, whose types are in e2e.types.d.ts). JavaScript, not TypeScript:
// Playwright loads it with Node, which strips no types in node_modules, where a project installs the kernel. Only the runner of Playwright
// loads it: its fixtures, and their tests, are in e2e/fixtures.js.
import { test as base } from "@playwright/test";
import { startEndToEndServer } from "./e2e/endToEndServer.js";
import { endToEndFixtures } from "./e2e/fixtures.js";

export { expect } from "@playwright/test";

/**
 * The `test` of the end-to-end tests, which run on the production build. Each worker of Playwright starts a server of the app of its own,
 * on a free port, in the environment of the tests (ENVIRONMENT); before each test, its backend boots again, and builds each of its
 * dependencies again: a di.ts that gives each backend a new data folder in this environment starts each test from an empty app. No test then
 * depends on what another did, nor on their order, and the tests run at once. The pages and the requests of the
 * test reach its server. When a test fails, what the server printed during it goes with its report. Playwright makes a new context of the
 * browser for each test too: its cookies and its storage start empty.
 */
export const test = base.extend(endToEndFixtures(env => startEndToEndServer({ root: process.cwd(), env })));
