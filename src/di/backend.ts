import { createBackend, type Backend, type BackendOptions } from "./createBackend.js";
import { discovered } from "./discovered.js";

let current: Backend | undefined;

/** Starts the backend that serves the requests, in the environment that the variable ENVIRONMENT names. */
export function startBackend(options: BackendOptions = {}): Backend {
  return current = createBackend(discovered, options);
}

/**
 * Stops the backend that serves the requests, if one started, then forgets it: its streams and its sockets, its timers, the starts and the
 * turns that run, the requests that the server still serves (the promise that it gives), the reactions, until the grace ends (the signal),
 * then what its container built. The next use starts a new one. A request that comes while it stops gets it: a new backend would outlive
 * the server, since nothing would stop it.
 */
export async function stopBackend(requestsDone?: Promise<unknown>, graceOver?: AbortSignal): Promise<void> {
  const stopping = current;
  await stopping?.stop(requestsDone, graceOver);
  if (current === stopping) current = undefined;
}

/** The backend that serves the requests, started on first use. */
export function backend(): Backend {
  return current ?? startBackend();
}

/** The controller that a route gives its request to, with the error responses of its context: the backend builds it once. */
export function controller<C extends object>(type: abstract new (...args: never[]) => C): C {
  return backend().controller(type);
}
