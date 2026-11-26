// The fixtures of the `test` of the end-to-end tests (src/testing/e2e.js), apart from Playwright, which only its runner loads: a test of
// CAITS gives them the start of a server of its own. JavaScript, not TypeScript: Playwright loads them with Node, which strips no types in
// node_modules, where a project installs the kernel.

/** @import { Fixtures, PlaywrightTestArgs, PlaywrightTestOptions, PlaywrightWorkerArgs, PlaywrightWorkerOptions } from "@playwright/test" */
/** @import { EndToEndServer } from "./endToEndServer.js" */
/** @import { EndToEndOptions, EndToEndTestArgs } from "../e2e.types.js" */

/**
 * The fixtures of the end-to-end tests. Each worker starts a server of the app of its own, with the variables of `serverEnv`, an option of
 * the worker, and stops it at its end. Each test starts with no backend: its backend boots at its first request, a page or a request of
 * `request`, with the variables of `backendEnv`, an option of the test, over those of the server. `beforeBoot` runs a work before that
 * boot, as the data that the test writes. At the end of the test, the server stops its backend: a boot that failed fails the test. When
 * the test fails, what the server printed during it goes with its report. The pages and the requests of the test reach the server.
 * @param {(env: Readonly<Record<string, string>>) => Promise<EndToEndServer>} start starts the server of a worker, with these variables
 * @returns {Fixtures<EndToEndTestArgs & { backend: void }, EndToEndOptions & { server: EndToEndServer }, PlaywrightTestArgs & PlaywrightTestOptions, PlaywrightWorkerArgs & PlaywrightWorkerOptions>}
 */
export function endToEndFixtures(start) {
  return {
    serverEnv: [{}, { scope: "worker", option: true }],
    server: [async ({ serverEnv }, use) => {
      const server = await start(serverEnv);
      await use(server);
      await server.stop();
    }, { scope: "worker" }],
    backendEnv: [{}, { option: true }],
    backend: [async ({ server, backendEnv }, use, testInfo) => {
      await server.startTest(backendEnv);
      await use();
      const notBooted = await server.endTest();
      if (notBooted || testInfo.status !== testInfo.expectedStatus) await testInfo.attach("server", { body: server.output(), contentType: "text/plain" });
      if (notBooted) throw notBooted;
    }, { auto: true }],
    // The test has started on the server before it writes its data, and before its pages and its requests reach the server.
    beforeBoot: async ({ server, backend: _started }, use) => { await use(work => server.beforeBoot(work)); },
    baseURL: async ({ server, backend: _started }, use) => { await use(server.url); }
  };
}
