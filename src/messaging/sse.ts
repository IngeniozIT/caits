/** The headers of a stream of server-sent events: no cache, and no compression that would hold its chunks back. */
export const SSE_HEADERS: Readonly<Record<string, string>> = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" };

/** Where a client of server-sent events ends a line. */
const LINE_BREAK = /\r\n|\r|\n/;

/** The value of a field that has one line: a line break would end the field, and start another one. */
function oneLine(field: "event" | "id", value: string): string {
  if (/[\r\n]/.test(value)) throw new Error(`The ${field} of a server-sent event holds no line break: ${JSON.stringify(value)}`);
  return value;
}

/**
 * A server-sent event that a controller writes: its name and its id, when it has them, and its data, a value that CAITS writes in JSON.
 * A client of the browser reads it with `JSON.parse(event.data)`.
 */
export type ServerSentEvent = { readonly event?: string; readonly id?: string; readonly data: unknown };

/** The text of a server-sent event whose data is written in JSON: a value that JSON cannot write, as a function, is refused. */
export function sseEventOf({ event, id, data }: ServerSentEvent): string {
  const json = JSON.stringify(data) as string | undefined;
  if (json === undefined) throw new TypeError(`The data of a server-sent event is a value of JSON, not ${typeof data}`);
  return sseEvent(json, { event, id });
}

/** A server-sent event: its name and its id when it has them, then its data, line by line. */
export function sseEvent(data: string, { event, id }: { readonly event?: string; readonly id?: string } = {}): string {
  const name = event === undefined ? "" : `event: ${oneLine("event", event)}\n`;
  const identity = id === undefined ? "" : `id: ${oneLine("id", id)}\n`;
  return `${name}${identity}${data.split(LINE_BREAK).map(line => `data: ${line}`).join("\n")}\n\n`;
}

/**
 * The text of the comment that ends a stream whose last room ended: the answer that its client follows is whole, so `followFeed` does not
 * connect again. A client of the browser ignores it, as any comment, and connects again.
 */
export const ROOMS_ENDED = "rooms-ended";

/** A comment, which a client of server-sent events ignores: it keeps the connection alive, and can tell a person what happens. */
export function sseComment(text: string): string {
  return `${text.split(LINE_BREAK).map(line => `: ${line}`).join("\n")}\n\n`;
}
