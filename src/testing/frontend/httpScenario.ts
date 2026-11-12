import { expect } from "vitest";
import type { Fetcher } from "../../di/Fetcher.js";

/** A request that the scenario expects, and the reply of the server to it. */
type Exchange = {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string | null>>;
  reply?: () => Response;
};

/** A request that the adapter sent: its method, its address, its body as text, and its headers. */
type Sent = { readonly method: string; readonly path: string; readonly body: string; readonly headers: Headers };

type Outcome<Result> = { readonly result: Result } | { readonly error: unknown };

/** The reply of the server: no body, a text as it is, or the JSON of any other value. */
function replyOf(status: number, body: unknown, headers: Readonly<Record<string, string>>): () => Response {
  if (body === undefined) return () => new Response(null, { status, headers });
  if (typeof body === "string") return () => new Response(body, { status, headers });
  return () => Response.json(body, { status, headers });
}

/** Whether the test expects a body of JSON: any value but none and a text. */
const isJson = (body: unknown) => body !== undefined && typeof body !== "string";

/** The headers that a request has, as the test expects them: the type of a body of JSON, then those of the test. */
const headersOf = (exchange: Exchange | undefined): Readonly<Record<string, unknown>> => exchange === undefined
  ? {}
  : { ...isJson(exchange.body) ? { "content-type": expect.stringMatching(/^application\/json\b/) } : {}, ...exchange.headers };

/** The body that the adapter sent, as the test expects it: its text, or the value of its JSON. */
function bodyAsExpected(sent: Sent, expected: unknown): unknown {
  if (!isJson(expected)) return sent.body;
  try {
    return JSON.parse(sent.body) as unknown;
  } catch {
    return sent.body;
  }
}

/**
 * The test of an adapter that calls an API through a Fetcher: the call of the adapter, each request that it sends, the reply of the
 * server to it, then what the call gives. No network: the fetcher of the scenario answers each request with its reply, in order.
 */
export class HttpScenario<Adapter, Result> {
  private readonly exchanges: Exchange[] = [];

  constructor(private readonly build: (fetcher: Fetcher) => Adapter, private readonly call: (adapter: Adapter) => Promise<Result>) {}

  /**
   * The next request that the adapter sends: its method, its address, and its body. A string is the text of the body as it is; any
   * other value is its JSON, with the type application/json. The headers are those that the request has, null for one that it does not
   * have; the others are free.
   */
  expectTheRequest(method: string, path: string, body?: unknown, headers: Readonly<Record<string, string | null>> = {}): this {
    this.exchanges.push({ method, path, body, headers });
    return this;
  }

  /** The reply of the server to the request before: its status, its body (none, a text as it is, or the JSON of a value), its headers. */
  givenTheServerReplies(status: number, body?: unknown, headers: Readonly<Record<string, string>> = {}): this {
    const exchange = this.exchanges.at(-1);
    if (exchange === undefined || exchange.reply !== undefined) throw new Error("HttpScenario: call expectTheRequest(...) before each givenTheServerReplies(...).");
    exchange.reply = replyOf(status, body, headers);
    return this;
  }

  /** The adapter sent the requests, and the call gave this result. */
  async expectTheResultToBe(result: Result): Promise<void> {
    const outcome = await this.run();
    if ("error" in outcome) throw new Error("HttpScenario: the call failed instead of giving a result.", { cause: outcome.error });
    expect(outcome.result).toStrictEqual(result);
  }

  /** The adapter sent the requests, and the call ended without an error. */
  async expectTheCallToEnd(): Promise<void> {
    const outcome = await this.run();
    if ("error" in outcome) throw new Error("HttpScenario: the call failed instead of ending.", { cause: outcome.error });
  }

  /** The adapter sent the requests, and the call failed with this error. */
  async expectTheErrorToBe(error: Error): Promise<void> {
    const outcome = await this.run();
    if (!("error" in outcome)) throw new Error(`HttpScenario: the call gave a result instead of an error: ${JSON.stringify(outcome.result)}`);
    expect(outcome.error).toStrictEqual(error);
  }

  /** Runs the call, then checks the requests that the adapter sent against those of the scenario. */
  private async run(): Promise<Outcome<Result>> {
    const unanswered = this.exchanges.find(exchange => exchange.reply === undefined);
    if (unanswered !== undefined) throw new Error(`HttpScenario: give the reply to ${unanswered.method} ${unanswered.path} with givenTheServerReplies(...).`);
    const sent: Sent[] = [];
    const fetcher: Fetcher = async (input, init) => {
      const request = new Request(new URL(input, "http://localhost"), init);
      const exchange = this.exchanges[sent.length];
      sent.push({ method: request.method, path: input, body: await request.text(), headers: request.headers });
      if (exchange?.reply === undefined) throw new Error(`HttpScenario: the adapter sent ${request.method} ${input}, which the scenario does not expect.`);
      return exchange.reply();
    };
    let outcome: Outcome<Result>;
    try {
      outcome = { result: await this.call(this.build(fetcher)) };
    } catch (error) {
      outcome = { error };
    }
    const seen = sent.map((request, index) => {
      const expected = this.exchanges[index];
      return {
        request: `${request.method} ${request.path}`,
        body: bodyAsExpected(request, expected?.body),
        headers: Object.fromEntries(Object.keys(headersOf(expected)).map(name => [name, request.headers.get(name)]))
      };
    });
    const wanted = this.exchanges.map(expected => ({ request: `${expected.method} ${expected.path}`, body: expected.body ?? "", headers: headersOf(expected) }));
    expect(seen, "the requests of the adapter").toEqual(wanted);
    return outcome;
  }
}

/** The call of the adapter that the test checks: the adapter gets the fetcher of the scenario. */
type CallStep<Adapter> = { givenTheCall<Result>(call: (adapter: Adapter) => Promise<Result>): HttpScenario<Adapter, Result> };

/**
 * The scenario of an adapter that calls an API: `build` makes the adapter with the fetcher of the scenario, and `givenTheCall` says
 * what the test calls.
 */
export const httpScenario = <Adapter>(build: (fetcher: Fetcher) => Adapter): CallStep<Adapter> => ({
  givenTheCall: call => new HttpScenario(build, call)
});
