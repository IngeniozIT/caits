// What `npm start` runs: `npm run build` builds the server of the app from this file, which the adapter of CAITS (adapter.js) gives to
// @marko/run. It serves the files, the pages and the handlers of the app as the entry of @marko/run does, gives the requests that ask for
// a WebSocket to the router too, boots the backend first, and stops it on SIGTERM, on SIGINT, or on an error that nothing handled. It
// listens on PORT, which the environment gives, or the .env file of the project, as for the commands of CAITS: 0 for any free port. The
// end-to-end tests start it with an IPC channel, and boot its backend again before each test, on a data folder of its own.
import { createMiddleware } from "@marko/run/adapter/middleware";
import { fetch } from "@marko/run/router";
import compression from "compression";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import createStaticServe from "serve-static";
import type { BackendOptions } from "../di/createBackend.js";
import { boot } from "./kernel.js";
import { loadPorts, portOf } from "./ports.js";
import { answerTheEndToEndTests, serve, stopOnSignalsAndErrors } from "./serve.js";

const folder = dirname(fileURLToPath(import.meta.url));
const middleware = createMiddleware(fetch);
const compress = compression({ flush: zlib.constants.Z_PARTIAL_FLUSH, threshold: 500 });
const servePublic = createStaticServe(`${folder}/public`, { index: false, redirect: false, maxAge: "10 minutes" });
const serveAssets = createStaticServe(`${folder}/public/assets`, { index: false, redirect: false, immutable: true, fallthrough: false, maxAge: "365 days" });

loadPorts(process.cwd(), ["PORT"]);
/** The options of the next boot of the backend: the end-to-end tests give each test a data folder of its own. */
let options: BackendOptions = {};
const served = await serve({
  port: portOf("PORT"),
  boot: () => boot(options),
  route: (request, incoming) => fetch(request, { request: incoming }),
  handle: (request, response) => {
    compress(request, response, () => {
      if (request.url?.startsWith("/assets/")) {
        request.url = request.url.slice("/assets".length);
        serveAssets(request, response, () => {
          response.statusCode = 404;
          response.end();
        });
      } else {
        servePublic(request, response, () => { middleware(request, response); });
      }
    });
  }
});
stopOnSignalsAndErrors(served.close);
answerTheEndToEndTests(served, dataDirectory => { options = { dataDirectory }; });
