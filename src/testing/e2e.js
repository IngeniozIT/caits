// The `test` of the end-to-end tests (@ingenioz-it/caits/testing/e2e, whose types are in e2e.types.d.ts). JavaScript, not TypeScript:
// Playwright loads it with Node, which strips no types in node_modules, where a project installs the kernel.
import { test as base } from "@playwright/test";
import { startEndToEndServer } from "./e2e/endToEndServer.js";

export { expect } from "@playwright/test";

/** @import { Fixtures, PlaywrightTestArgs, PlaywrightTestOptions, PlaywrightWorkerArgs, PlaywrightWorkerOptions } from "@playwright/test" */
/** @import { EndToEndServer } from "./e2e/endToEndServer.js" */
/** @import { EndToEndOptions, EndToEndTestFixtures } from "./e2e.types.js" */

/**
 * @type {Fixtures<EndToEndTestFixtures, EndToEndOptions & { server: EndToEndServer }, PlaywrightTestArgs & PlaywrightTestOptions, PlaywrightWorkerArgs & PlaywrightWorkerOptions>}
 */
const fixtures = {
  serverEnv: [{}, { scope: "worker", option: true }],
  server: [async ({ serverEnv }, use) => {
    const server = await startEndToEndServer({ root: process.cwd(), env: serverEnv });
    await use(server);
    await server.stop();
  }, { scope: "worker" }],
  files: [{}, { option: true }],
  dataDirectory: [async ({ server, files }, use, testInfo) => {
    await use(await server.reboot(files));
    if (testInfo.status !== testInfo.expectedStatus) await testInfo.attach("server", { body: server.output(), contentType: "text/plain" });
  }, { auto: true }],
  // The backend of the test boots before its pages and its requests reach the server.
  baseURL: async ({ server, dataDirectory: _booted }, use) => { await use(server.url); }
};

/**
 * The `test` of the end-to-end tests, which run on the production build. Each worker of Playwright starts a server of the app of its own,
 * on a free port; before each test, its backend boots again, empty, on a new data folder in tmp, with the files of the test. Each test thus
 * starts from an empty app: no test depends on what another did, nor on their order, and the tests run at once. The pages and the requests
 * of the test reach its server. When a test fails, what the server printed during it goes with its report. Playwright makes a new context
 * of the browser for each test too: its cookies and its storage start empty.
 */
export const test = base.extend(fixtures);
