// The fixtures of the `test` of the end-to-end tests (src/testing/e2e.js), apart from Playwright, which only its runner loads: a test of
// CAITS gives them the start of a server of its own. JavaScript, not TypeScript: Playwright loads them with Node, which strips no types in
// node_modules, where a project installs the kernel.

/** @import { Fixtures, PlaywrightTestArgs, PlaywrightTestOptions, PlaywrightWorkerArgs, PlaywrightWorkerOptions } from "@playwright/test" */
/** @import { EndToEndServer } from "./endToEndServer.js" */
/** @import { EndToEndOptions, EndToEndTestFixtures } from "../e2e.types.js" */

/**
 * The fixtures of the end-to-end tests. Each worker starts a server of the app of its own, with the variables of `serverEnv`, an option of
 * the worker, and stops it at its end. Before each test, even one that loads no page, the backend boots again on a new data folder, with
 * the `files` of the test, an option of the test; when the test fails, what the server printed during it goes with its report. The pages
 * and the requests of the test reach the server once its backend booted.
 * @param {(env: Readonly<Record<string, string>>) => Promise<EndToEndServer>} start starts the server of a worker, with these variables
 * @returns {Fixtures<EndToEndTestFixtures, EndToEndOptions & { server: EndToEndServer }, PlaywrightTestArgs & PlaywrightTestOptions, PlaywrightWorkerArgs & PlaywrightWorkerOptions>}
 */
export function endToEndFixtures(start) {
  return {
    serverEnv: [{}, { scope: "worker", option: true }],
    server: [async ({ serverEnv }, use) => {
      const server = await start(serverEnv);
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
}
