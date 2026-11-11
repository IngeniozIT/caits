import { expect } from "vitest";
import type { TimerController } from "../../messaging/TimerController.js";
import { offerUpgrade, type Connection } from "../../messaging/upgrades.js";
import type { startPresentationApplication } from "./presentationApplication.js";

type PresentationApplication = ReturnType<typeof startPresentationApplication>;

/** The body of a request, and its type: a form, a text as it is, or JSON. */
function bodyOf(body: unknown): RequestInit {
  if (body === undefined) return {};
  // A form, which fetch sends with its type: multipart/form-data for a FormData, application/x-www-form-urlencoded for URLSearchParams.
  if (body instanceof FormData || body instanceof URLSearchParams) return { body };
  return { body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } };
}

/** How long a test waits for the messages that it expects from a socket, in milliseconds. */
const SOCKET_WAIT_MS = 1000;

/** The headers of a request that asks for a WebSocket, as a browser sends them. */
const HANDSHAKE: Readonly<Record<string, string>> = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" };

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
  private timer: (abstract new (...args: never[]) => TimerController<object>) | undefined;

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
   * A request that asks for a WebSocket, at this path, with these headers: the scenario offers the upgrade, as the server does, and plays
   * its client. `expectTheSocketToReceive` opens it; `expectTheResponseToBe` reads the response of a request that the controller refuses.
   */
  givenTheSocket(path: string, headers: Readonly<Record<string, string>> = {}): this {
    this.givenTheRequest("GET", path, undefined, { ...HANDSHAKE, ...headers });
    const client: SocketClient = { sends: [], received: [] };
    offerUpgrade(this.request!, {
      accept: connection => {
        client.connection = connection;
        return {
          send: text => { client.received.push(text); },
          close: (code, reason) => { client.closed = { code, reason }; }
        };
      }
    });
    this.socket = client;
    return this;
  }

  /** The messages that the client of the socket sends once it opens, one after the other. */
  givenTheClientSends(...texts: string[]): this {
    if (this.socket === undefined) throw new Error("PresentationScenario: call givenTheSocket(...) before givenTheClientSends(...).");
    this.socket.sends.push(...texts);
    return this;
  }

  /**
   * Opens the socket, sends the messages of the client, then reads what the socket writes, as many messages as the test expects, and no
   * more: then the client leaves. The socket stays open until then. The signal that went with each DTO aborts when the client leaves: the
   * handlers see it leave.
   */
  async expectTheSocketToReceive(...messages: string[]): Promise<void> {
    const client = this.socket;
    if (client === undefined || this.request === undefined) throw new Error("PresentationScenario: call givenTheSocket(...) before expectTheSocketToReceive(...).");
    const response = await this.app.fetch(this.request);
    const { connection } = client;
    if (connection === undefined) throw new Error(`The socket did not open: the controller answered ${response.status} ${await response.text()}`);
    for (const text of client.sends) connection.onMessage(text);
    const until = Date.now() + SOCKET_WAIT_MS;
    while (client.received.length < messages.length && client.closed === undefined && Date.now() < until) await new Promise(resolve => { setTimeout(resolve, 5); });
    // A message more than the test expects comes now, or never.
    await new Promise(resolve => { setTimeout(resolve, 5); });
    expect(client.received).toEqual(messages);
    expect(client.closed, "the server closed the socket").toBeUndefined();
    connection.onClose();
    await new Promise(resolve => { setTimeout(resolve, 0); });
    this.app.messageBus.verify();
    this.app.messageBus.verifyLeft();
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

  /** The events that the application publishes when it receives the last message, before it answers: a stream writes them. */
  givenTheApplicationPublishes(...events: object[]): this {
    this.app.messageBus.publishTheLast(events);
    return this;
  }

  /** The application never answers the last message: its handler keeps running, while a stream writes what it published. */
  givenTheApplicationKeepsRunning(): this {
    this.app.messageBus.keepTheLastRunning();
    return this;
  }

  givenTheApplicationFails(error: Error): this {
    this.app.messageBus.failTheLast(error);
    return this;
  }

  /** Runs one turn of the timer: it runs every `every` milliseconds, sends what the test expects, and reports no error. */
  async expectTheTurnToRunEvery(every: number): Promise<void> {
    if (this.timer === undefined) throw new Error("PresentationScenario: call givenTheTimer(...) before expectTheTurnToRunEvery(...).");
    expect(await this.app.tick(this.timer)).toBe(every);
    expect(this.app.reportedErrors).toEqual([]);
    this.app.messageBus.verify();
  }

  /** Reads the whole stream of the response: its status, its headers (null for a header that it does not have), and its text. */
  async expectTheStreamToBe(status: number, text: string, headers: Record<string, string | null> = {}): Promise<void> {
    const response = await this.stream(status, headers);
    expect(await response.text()).toBe(text);
    this.app.messageBus.verify();
  }

  /**
   * Reads the start of the stream of the response, as long as the text, then the client leaves: the test of a feed, or of a client that
   * leaves. The signal that went with each DTO aborts then: the handler sees the client leave.
   */
  async expectTheStreamToStartWith(status: number, text: string, headers: Record<string, string | null> = {}): Promise<void> {
    const reader = (await this.stream(status, headers)).body!.getReader();
    const decoder = new TextDecoder();
    let read = "";
    while (read.length < text.length) {
      const chunk = await reader.read();
      if (chunk.done) break;
      read += decoder.decode(chunk.value, { stream: true });
    }
    expect(read.slice(0, text.length)).toBe(text);
    this.client.abort();
    await reader.cancel();
    await new Promise(resolve => { setTimeout(resolve, 0); });
    this.app.messageBus.verify();
    this.app.messageBus.verifyLeft();
  }

  private async stream(status: number, headers: Record<string, string | null>): Promise<Response> {
    if (this.request === undefined) throw new Error("PresentationScenario: call givenTheRequest(...) before reading its stream.");
    const response = await this.app.fetch(this.request);
    expect(response.status).toBe(status);
    for (const [name, value] of Object.entries(headers)) expect(response.headers.get(name), `header ${name}`).toBe(value);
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
