/**
 * The upgrades to a WebSocket that the server of an app offers to the routes, with the request of the web that asks for one: the server
 * (server/serve.js) offers an upgrade with each request that asks for one, then gives the request to the router, which gives the same
 * request to the route, and the socket controller of the route accepts it. The server is JavaScript, which `caits dev` loads with Node,
 * and this module TypeScript, which Vite loads: the offer is a property of the request, under a symbol that both name.
 */

/** What a socket controller gives the connection that it accepts. */
export type Connection = {
  /** How often the server pings the client, in milliseconds: a client that did not answer the last ping is gone, and its connection closes. */
  readonly pingMs: number;
  /** The largest message that the client may send, in bytes: a larger one closes the connection (1009). */
  readonly maxSize: number;
  /** Each text message that the client sends. A binary message closes the connection (1003). */
  readonly onMessage: (text: string) => void;
  /** The end of the connection, whoever closed it: once. */
  readonly onClose: () => void;
};

/** An open WebSocket, as a socket controller holds it. */
export type Socket = {
  /** Sends a text message. Once the connection closes, it sends nothing. */
  send(text: string): void;
  /** Closes the connection, with a code and its reason. */
  close(code: number, reason: string): void;
};

/**
 * The upgrade that a request asks for. `accept` turns its connection into a WebSocket, and gives it; or nothing, when the client left, or
 * when its request is not a WebSocket that the server takes: the server has then answered the client itself.
 */
export type Upgrade = { accept(connection: Connection): Socket | undefined };

/** Where a request of the web holds the upgrade that the server offers: serve.js names the same symbol. */
const UPGRADE = Symbol.for("caits.upgrade");


/** Offers an upgrade with a request of the web, as the server does: the presentation tests of a socket controller do it too. */
export function offerUpgrade(request: Request, upgrade: Upgrade): void {
  Object.defineProperty(request, UPGRADE, { value: upgrade });
}

/** The upgrade that the server offers with a request of the web, if it asks for one. */
export function upgradeOf(request: Request): Upgrade | undefined {
  const offered: unknown = Reflect.get(request, UPGRADE);
  return isUpgrade(offered) ? offered : undefined;
}

/** Whether a value is the upgrade that the server offers: an object that accepts it. */
const isUpgrade = (value: unknown): value is Upgrade => typeof value === "object" && value !== null && "accept" in value && typeof value.accept === "function";
