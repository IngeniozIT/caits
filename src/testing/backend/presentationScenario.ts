import { expect } from "vitest";
import type { DomainEvent } from "../../DomainEvent.js";
import type { StartController } from "../../messaging/StartController.js";
import type { TimerController } from "../../messaging/TimerController.js";
import type { ServerSentEvent } from "../../messaging/sse.js";
import { offerUpgrade, type Connection } from "../../messaging/upgrades.js";
import { flushPromises } from "../shared/time.js";
import type { RoomMessage, startPresentationApplication } from "./presentationApplication.js";

/** What a scenario reads of the application of the presentation tests: a test gives its fakes to `use` itself. */
type PresentationApplication = Omit<ReturnType<typeof startPresentationApplication>, "use">;

/** The body of a request, and its type: a form, a text as it is, or JSON. */
function bodyOf(body: unknown): RequestInit {
  if (body === undefined) return {};
  // A form, which fetch sends with its type: multipart/form-data for a FormData, application/x-www-form-urlencoded for URLSearchParams.
  if (body instanceof FormData || body instanceof URLSearchParams) return { body };
  return { body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } };
}

/**
 * The turns that a test lets the promises of a socket run, one after the other: the controller, the fake message bus and the handlers
 * answer in promises, so what a socket writes without a timer, it has written then. A turn is one `flushPromises()`.
 */
const SOCKET_TURNS = Array.from({ length: 100 });

/** The headers of a request that asks for a WebSocket, as a browser sends them. */
const HANDSHAKE: Readonly<Record<string, string>> = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" };

/** A message of the client: a string is its text as it is (`"not json"`), any other value its JSON. */
const textOf = (message: unknown) => typeof message === "string" ? message : JSON.stringify(message);

/** The value of the JSON of a text, or the text itself when it is not JSON. */
function valueOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** The messages that the socket wrote, as the test expects them: a string as the text as it is, any other value as the value of its JSON. */
const asExpected = (received: readonly string[], expected: readonly unknown[]) =>
  received.map((text, index) => typeof expected[index] === "string" ? text : valueOf(text));

/** Where a client of server-sent events ends a line. */
const LINE_BREAK = /\r\n|\r|\n/;

/**
 * The server-sent events of the text of a stream, as a browser reads them: the `event` and the `id` that each event writes, and the value
 * of the JSON of its `data`, its lines joined by line breaks. A comment, and an event without data, count for nothing. The text after the
 * last blank line is an event that has not ended: it is left out.
 */
function eventsOf(text: string): ServerSentEvent[] {
  const events: ServerSentEvent[] = [];
  let fields: { event?: string; id?: string } = {};
  let data: string[] = [];
  for (const line of text.split(LINE_BREAK)) {
    if (line === "") {
      if (data.length > 0) events.push({ ...fields, data: valueOf(data.join("\n")) });
      fields = {};
      data = [];
    }
    // A field is its name, a colon and its value, after one space. A line without a colon is a field without a value; a comment, which
    // starts with a colon, and a blank line have no name.
    const [name, ...colons] = line.split(":");
    const value = colons.join(":").replace(/^ /, "");
    if (name === "event" || name === "id") fields[name] = value;
    if (name === "data") data.push(value);
  }
  return events;
}

/** What a stream gives when nothing more comes while the promises run: it is still open, and waits for a message. */
const SILENCE = Symbol("silence");

/**
 * The text of a stream, chunk by chunk, as a client reads it: a character that two chunks cut is read whole, and the end of the stream
 * gives undefined. `nextOrSilence` gives SILENCE when no chunk comes while the promises run.
 */
function readerOf(response: Response) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const next = async (): Promise<string | undefined> => {
    const chunk = await reader.read();
    return chunk.done ? undefined : decoder.decode(chunk.value, { stream: true });
  };
  return {
    next,
    nextOrSilence: (): Promise<string | undefined | typeof SILENCE> => Promise.race([next(), flushPromises().then((): typeof SILENCE => SILENCE)]),
    cancel: () => reader.cancel()
  };
}

/** The client of a socket that a test opens: what it sends once the socket opens, what it receives, and how the server closed it. */
type SocketClient = {
  readonly sends: string[];
  readonly received: string[];
  connection?: Connection;
  closed?: { readonly code: number; readonly reason: string };
};

export class PresentationScenario {
  private request: Request | undefined;
  private socket: SocketClient | undefined;
  /** The client of the request: it leaves when the test has read the start of a stream. */
  private readonly client = new AbortController();
  private starting: (abstract new (...args: never[]) => StartController<object>) | undefined;
  private timer: (abstract new (...args: never[]) => TimerController<object>) | undefined;
  private event: DomainEvent | undefined;
  /** The messages that the rooms receive once the stream or the socket of the request is open. */
  private readonly roomMessages: RoomMessage[] = [];
  /** The errors that the controller reports, as the test expects them: none by default. */
  private reported: readonly Error[] = [];

  constructor(private readonly app: PresentationApplication) {}

  /**
   * A request with a body sends it as JSON: a string is the text of the body as it is (`"{not json"`), any other value its JSON. A
   * FormData is sent as a form, multipart/form-data, with its files, and URLSearchParams as a form of URL encoding. The headers go with
   * it, over the type that its body gives.
   */
  givenTheRequest(method: string, path: string, body?: unknown, headers: Readonly<Record<string, string>> = {}): this {
    const sent = bodyOf(body);
    this.request = new Request(`http://localhost${path}`, { method, signal: this.client.signal, ...sent, headers: { ...sent.headers as Record<string, string> | undefined, ...headers } });
    return this;
  }

  /**
   * A request that asks for a WebSocket, at this path, with the headers of the handshake of a browser and these: the scenario offers the
   * upgrade, as the server does, and plays its client. `expectTheSocketToReceive` and `expectTheSocketToClose` open it;
   * `expectTheResponseToBe` reads the response of a request that the controller refuses.
   */
  givenTheSocket(path: string, headers: Readonly<Record<string, string>> = {}): this {
    this.givenTheRequest("GET", path, undefined, { ...HANDSHAKE, ...headers });
    const client: SocketClient = { sends: [], received: [] };
    offerUpgrade(this.request!, {
      accept: connection => {
        client.connection = connection;
        return {
          // As a socket of the server: once the connection closes, it sends nothing.
          send: text => { if (client.closed === undefined) client.received.push(text); },
          close: (code, reason) => { client.closed = { code, reason }; }
        };
      }
    });
    this.socket = client;
    return this;
  }

  /**
   * The messages that the client of the socket sends once it opens, one after the other: a string is the text of the message as it is
   * (`"not json"`), any other value its JSON.
   */
  givenTheClientSends(...messages: unknown[]): this {
    if (this.socket === undefined) throw new Error("PresentationScenario: call givenTheSocket(...) before givenTheClientSends(...).");
    this.socket.sends.push(...messages.map(textOf));
    return this;
  }

  /**
   * Opens the socket, gives the rooms their messages, sends the messages of the client, then reads what the socket writes, as many
   * messages as the test expects, and no more: then the client leaves. A message is the value of its JSON, `{ event, data }`; a string
   * is the text of a message as it is. The socket stays open until then, and the controller reports no error, but those of
   * `expectItToReport`.
   */
  async expectTheSocketToReceive(...messages: unknown[]): Promise<void> {
    const { client, connection } = await this.openTheSocket("expectTheSocketToReceive");
    for (const _turn of SOCKET_TURNS) {
      if (client.received.length >= messages.length) break;
      await flushPromises();
    }
    // A message more than the test expects comes now, or never.
    await flushPromises();
    expect(asExpected(client.received, messages)).toEqual(messages);
    expect(client.closed, "the server closed the socket").toBeUndefined();
    expect(this.app.reportedErrors, "the errors that the controller reported").toEqual(this.reported);
    await this.leave(connection);
  }

  /**
   * Opens the socket, gives the rooms their messages, sends the messages of the client, then lets the socket run, all its turns: the
   * server writes these messages, then closes the socket with this code, 1011 when the controller fails. A message is the value of its
   * JSON, a string the text of a message as it is. The errors that the controller reported are in `app.reportedErrors`.
   */
  async expectTheSocketToClose(code: number, ...messages: unknown[]): Promise<void> {
    const { client, connection } = await this.openTheSocket("expectTheSocketToClose");
    for (const _turn of SOCKET_TURNS) await flushPromises();
    expect(asExpected(client.received, messages)).toEqual(messages);
    expect(client.closed?.code, "the code of the close").toBe(code);
    await this.leave(connection);
  }

  /** Opens the socket of the request, gives the rooms their messages, then sends the messages of the client. */
  private async openTheSocket(step: string): Promise<{ client: SocketClient; connection: Connection }> {
    const client = this.socket;
    if (client === undefined || this.request === undefined) throw new Error(`PresentationScenario: call givenTheSocket(...) before ${step}(...).`);
    const response = await this.app.fetch(this.request);
    const { connection } = client;
    if (connection === undefined) throw new Error(`The socket did not open: the controller answered ${response.status} ${await response.text()}`);
    this.giveTheRoomsTheirMessages();
    for (const text of client.sends) connection.onMessage(text);
    return { client, connection };
  }

  /** The connection ends, as the client leaves, or as the close that the server asked ends. */
  private async leave(connection: Connection): Promise<void> {
    connection.onClose();
    await flushPromises();
    this.app.messageBus.verify();
  }

  private giveTheRoomsTheirMessages(): void {
    for (const { room, event, data, ends } of this.roomMessages) {
      const connections = this.app.rooms.to(room);
      if (ends === true) connections.end(event, data);
      else connections.emit(event, data);
    }
  }

  /** The start controller whose start the test runs, instead of a request. */
  givenTheStart(starting: abstract new (...args: never[]) => StartController<object>): this {
    this.starting = starting;
    return this;
  }

  /** The timer controller whose turn the test runs, instead of a request. */
  givenTheTimer(timer: abstract new (...args: never[]) => TimerController<object>): this {
    this.timer = timer;
    return this;
  }

  expectItToSend(message: object): this {
    this.app.messageBus.expect(message);
    return this;
  }

  givenTheApplicationReplies(output: unknown): this {
    this.app.messageBus.replyToTheLast(output);
    return this;
  }

  /**
   * A message that a room receives once the stream or the socket of the request is open, as an event controller writes it: the client
   * gets it when the controller joined the room.
   */
  givenTheRoomReceives(room: string, event: string, data: unknown): this {
    this.roomMessages.push({ room, event, data });
    return this;
  }

  /**
   * The last message of a room, once the stream or the socket of the request is open, as an event controller ends the room: the client
   * gets it when the controller joined the room. Then it leaves the room: a stream that follows no other room ends, a socket stays open.
   */
  givenTheRoomEnds(room: string, event: string, data: unknown): this {
    this.roomMessages.push({ room, event, data, ends: true });
    return this;
  }

  /** The event that a handler publishes, instead of a request: the event controllers hear it. */
  givenTheEvent(event: DomainEvent): this {
    this.event = event;
    return this;
  }

  givenTheApplicationFails(error: Error): this {
    this.app.messageBus.failTheLast(error);
    return this;
  }

  /**
   * The errors that the controller reports, in their order, as one that fails in a way that it does not expect answers a problem of 500,
   * and reports its error: `expectTheSocketToReceive` and `expectTheRoomToReceive` check them, instead of no error.
   */
  expectItToReport(...errors: Error[]): this {
    this.reported = errors;
    return this;
  }

  /** Runs the start: it sends what the test expects, and reports no error. */
  async expectTheStartToRun(): Promise<void> {
    if (this.starting === undefined) throw new Error("PresentationScenario: call givenTheStart(...) before expectTheStartToRun(...).");
    await this.app.start(this.starting);
    expect(this.app.reportedErrors).toEqual([]);
    this.app.messageBus.verify();
  }

  /** Runs one turn of the timer: it runs every `every` milliseconds, sends what the test expects, and reports no error. */
  async expectTheTurnToRunEvery(every: number): Promise<void> {
    if (this.timer === undefined) throw new Error("PresentationScenario: call givenTheTimer(...) before expectTheTurnToRunEvery(...).");
    expect(await this.app.tick(this.timer)).toBe(every);
    expect(this.app.reportedErrors).toEqual([]);
    this.app.messageBus.verify();
  }

  /**
   * Gives the event to the event controllers: this room receives these messages, `{ event, data }`, in their order, and no room receives
   * another one; the last message, which ends the room, is `{ event, data, ends: true }`. The event controllers report no error, but those
   * of `expectItToReport`.
   */
  expectTheRoomToReceive(room: string, ...messages: readonly { readonly event: string; readonly data: unknown; readonly ends?: true }[]): void {
    if (this.event === undefined) throw new Error("PresentationScenario: call givenTheEvent(...) before expectTheRoomToReceive(...).");
    this.app.hear(this.event);
    expect(this.app.rooms.received).toEqual(messages.map(message => ({ room, ...message })));
    expect(this.app.reportedErrors, "the errors that the event controllers reported").toEqual(this.reported);
  }

  /**
   * Reads the start of the stream of the response, as many events as the test expects, or as long as the text, then the client leaves: a
   * stream of the rooms ends only when the last of its rooms ends (`expectTheStreamToBe` reads it whole). The rooms get their messages
   * once the response came. The status and the headers of the response are checked (null for a header that it does not have). An event
   * is `{ event, id, data }`, as a browser reads it, with the value of the JSON of its data; a string is the text of the start of the
   * stream as it is, with its comments.
   */
  async expectTheStreamToStartWith(status: number, events: string | readonly ServerSentEvent[], headers: Record<string, string | null> = {}): Promise<void> {
    const text = readerOf(await this.stream(status, headers));
    const enough = (read: string) => typeof events === "string" ? read.length >= events.length : eventsOf(read).length >= events.length;
    let read = "";
    while (!enough(read)) {
      const next = await text.next();
      if (next === undefined) break;
      read += next;
    }
    if (typeof events === "string") expect(read.slice(0, events.length)).toBe(events);
    else expect(eventsOf(read).slice(0, events.length)).toEqual(events);
    this.client.abort();
    await text.cancel();
    await flushPromises();
    this.app.messageBus.verify();
  }

  /**
   * Reads the whole stream of the response, until it ends, as a browser reads it, and compares all its events, or all its text: a stream
   * of the rooms ends when the last of its rooms ends (`givenTheRoomEnds`). A stream that has not ended once the rooms got their messages
   * fails the test, and its client leaves. The status and the headers of the response are checked, as in `expectTheStreamToStartWith`.
   */
  async expectTheStreamToBe(status: number, events: string | readonly ServerSentEvent[], headers: Record<string, string | null> = {}): Promise<void> {
    const text = readerOf(await this.stream(status, headers));
    let read = "";
    for (let next = await text.nextOrSilence(); next !== undefined; next = await text.nextOrSilence()) {
      if (next === SILENCE) {
        this.client.abort();
        await text.cancel();
        throw new Error("PresentationScenario: the stream has not ended. A stream of the rooms ends when the last of its rooms ends: givenTheRoomEnds(...).");
      }
      read += next;
    }
    if (typeof events === "string") expect(read).toBe(events);
    else expect(eventsOf(read)).toEqual(events);
    this.app.messageBus.verify();
  }

  private async stream(status: number, headers: Record<string, string | null>): Promise<Response> {
    if (this.request === undefined) throw new Error("PresentationScenario: call givenTheRequest(...) before reading its stream.");
    const response = await this.app.fetch(this.request);
    expect(response.status).toBe(status);
    for (const [name, value] of Object.entries(headers)) expect(response.headers.get(name), `header ${name}`).toBe(value);
    this.giveTheRoomsTheirMessages();
    return response;
  }

  /** Reads the response: its status, its body, and its headers, null for a header that it does not have. */
  async expectTheResponseToBe(status: number, body?: unknown, headers: Record<string, string | null> = {}): Promise<void> {
    if (this.request === undefined) throw new Error("PresentationScenario: call givenTheRequest(...) before expectTheResponseToBe(...).");
    const response = await this.app.fetch(this.request);

    expect(response.status).toBe(status);
    for (const [name, value] of Object.entries(headers)) expect(response.headers.get(name), `header ${name}`).toBe(value);
    if (body === undefined) expect(await response.text()).toBe("");
    else expect(await response.json()).toEqual(body);
    this.app.messageBus.verify();
  }
}

export const presentationScenario = (app: PresentationApplication): PresentationScenario => new PresentationScenario(app);
