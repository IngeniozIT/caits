import { describe, expect, test } from "vitest";
import type { Fetcher } from "../../di/Fetcher.js";
import { httpScenario } from "./httpScenario.js";

/** A small adapter of notes, as an app writes one: each method sends its request through the fetcher, and reads the reply. */
class HttpNotes {
  constructor(private readonly fetcher: Fetcher) {}

  async list(): Promise<string[]> {
    const response = await this.fetcher("/api/notes");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return ((await response.json()) as { notes: string[] }).notes;
  }

  async add(text: string, init: RequestInit = {}): Promise<void> {
    const response = await this.fetcher("/api/notes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), ...init });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  }

  /** Two requests: the note, then the list. */
  async addThenList(text: string): Promise<string[]> {
    await this.add(text);
    return await this.list();
  }

  /** The raw text of the reply, its status and a header: what the reply of the scenario gives. */
  async raw(init?: RequestInit): Promise<[number, string, string | null]> {
    const response = await this.fetcher("/api/raw", init);
    return [response.status, await response.text(), response.headers.get("x-note")];
  }
}

const notes = httpScenario(fetcher => new HttpNotes(fetcher));

describe("the scenario of an adapter that calls an API", () => {
  test("checks the request of the call, gives it the reply of the server, and checks the result", async () => {
    await notes
      .givenTheCall(adapter => adapter.list())
      .expectTheRequest("GET", "/api/notes")
      .givenTheServerReplies(200, { notes: ["Hello"] })
      .expectTheResultToBe(["Hello"]);
  });

  test("reads a body of JSON as its value, and a call that gives nothing ends", async () => {
    await notes
      .givenTheCall(adapter => adapter.add("Hello"))
      .expectTheRequest("POST", "/api/notes", { text: "Hello" })
      .givenTheServerReplies(201)
      .expectTheCallToEnd();
  });

  test("a body given as a string is the text of the request, as it is", async () => {
    await notes
      .givenTheCall(adapter => adapter.add("Hello"))
      .expectTheRequest("POST", "/api/notes", '{"text":"Hello"}')
      .givenTheServerReplies(201)
      .expectTheCallToEnd();
  });

  test("a body given as a string fails when the text of the request differs", async () => {
    await expect(notes
      .givenTheCall(adapter => adapter.add("Hello"))
      .expectTheRequest("POST", "/api/notes", '{ "text": "Hello" }')
      .givenTheServerReplies(201)
      .expectTheCallToEnd()).rejects.toThrow("the requests of the adapter");
  });

  test("checks each request, in order, with its own reply", async () => {
    await notes
      .givenTheCall(adapter => adapter.addThenList("Hello"))
      .expectTheRequest("POST", "/api/notes", { text: "Hello" })
      .givenTheServerReplies(201)
      .expectTheRequest("GET", "/api/notes")
      .givenTheServerReplies(200, { notes: ["Hello"] })
      .expectTheResultToBe(["Hello"]);
  });

  test("checks the error of the call", async () => {
    await notes
      .givenTheCall(adapter => adapter.list())
      .expectTheRequest("GET", "/api/notes")
      .givenTheServerReplies(503, "down")
      .expectTheErrorToBe(new Error("HTTP 503"));
  });

  test("an error other than the test expects fails it", async () => {
    await expect(notes
      .givenTheCall(adapter => adapter.list())
      .expectTheRequest("GET", "/api/notes")
      .givenTheServerReplies(503, "down")
      .expectTheErrorToBe(new Error("HTTP 500"))).rejects.toThrow("HTTP 500");
  });

  test("the reply has no body, a text as it is, or the JSON of a value, with its status and its headers", async () => {
    const raw = (body: unknown) => notes
      .givenTheCall(adapter => adapter.raw())
      .expectTheRequest("GET", "/api/raw")
      .givenTheServerReplies(202, body, { "x-note": "kept" });
    await raw(undefined).expectTheResultToBe([202, "", "kept"]);
    await raw("plain").expectTheResultToBe([202, "plain", "kept"]);
    await raw({ a: 1 }).expectTheResultToBe([202, '{"a":1}', "kept"]);
  });

  test("checks the headers that the test gives, null for one that the request does not have, and lets the others free", async () => {
    const adding = (init: RequestInit, headers: Record<string, string | null>) => notes
      .givenTheCall(adapter => adapter.add("Hello", init))
      .expectTheRequest("POST", "/api/notes", { text: "Hello" }, headers)
      .givenTheServerReplies(201)
      .expectTheCallToEnd();
    await adding({ headers: { "content-type": "application/json", "x-token": "t1" } }, { "X-Token": "t1", "x-other": null });
    await adding({ headers: { "content-type": "application/json", "x-token": "t1" } }, {});
    await expect(adding({ headers: { "content-type": "application/json", "x-token": "t2" } }, { "x-token": "t1" })).rejects.toThrow("the requests of the adapter");
    await expect(adding({ headers: { "content-type": "application/json", "x-other": "o" } }, { "x-other": null })).rejects.toThrow("the requests of the adapter");
  });

  test.for([
    { scenario: "another method", init: { method: "PUT" } },
    { scenario: "another body", init: { body: '{"text":"Bye"}' } },
    { scenario: "a body that is not JSON", init: { body: "text=Hello" } },
    { scenario: "a body of JSON without its type", init: { headers: { "content-type": "text/plain" } } },
    { scenario: "a body of JSON whose type only ends with application/json", init: { headers: { "content-type": "text/x-application/json" } } }
  ])("fails when the adapter sends $scenario", async ({ init }) => {
    await expect(notes
      .givenTheCall(adapter => adapter.add("Hello", init))
      .expectTheRequest("POST", "/api/notes", { text: "Hello" })
      .givenTheServerReplies(201)
      .expectTheCallToEnd()).rejects.toThrow("the requests of the adapter");
  });

  test("shows a body that is not JSON as its text, when the test expects JSON", async () => {
    await expect(notes
      .givenTheCall(adapter => adapter.add("Hello", { body: "text=Hello" }))
      .expectTheRequest("POST", "/api/notes", { text: "Hello" })
      .givenTheServerReplies(201)
      .expectTheCallToEnd()).rejects.toMatchObject({ actual: [{ request: "POST /api/notes", body: "text=Hello" }] });
  });

  test("fails when the call gives another result", async () => {
    await expect(notes
      .givenTheCall(adapter => adapter.list())
      .expectTheRequest("GET", "/api/notes")
      .givenTheServerReplies(200, { notes: ["Hello"] })
      .expectTheResultToBe(["Bye"])).rejects.toThrow("to strictly equal");
  });

  test("fails when the adapter sends a request at another address", async () => {
    await expect(notes
      .givenTheCall(adapter => adapter.list())
      .expectTheRequest("GET", "/api/notes/")
      .givenTheServerReplies(200, { notes: [] })
      .expectTheResultToBe([])).rejects.toThrow("the requests of the adapter");
  });

  test("fails when the adapter sends a request that the scenario does not expect, and tells it to the adapter too", async () => {
    let told: unknown;
    await expect(httpScenario(fetcher => fetcher)
      .givenTheCall(async fetcher => {
        await fetcher("/api/notes");
        await fetcher("/api/more").catch((error: unknown) => { told = error; });
      })
      .expectTheRequest("GET", "/api/notes")
      .givenTheServerReplies(200)
      .expectTheCallToEnd()).rejects.toThrow("the requests of the adapter");
    expect(told).toStrictEqual(new Error("HttpScenario: the adapter sent GET /api/more, which the scenario does not expect."));
  });

  test("fails when the adapter sends fewer requests than the scenario expects", async () => {
    await expect(notes
      .givenTheCall(adapter => adapter.list())
      .expectTheRequest("GET", "/api/notes")
      .givenTheServerReplies(200, { notes: [] })
      .expectTheRequest("GET", "/api/notes")
      .givenTheServerReplies(200, { notes: [] })
      .expectTheResultToBe([])).rejects.toThrow("the requests of the adapter");
  });

  test("checks the requests before the outcome: a request that the scenario does not expect is the failure that it shows", async () => {
    await expect(notes
      .givenTheCall(adapter => adapter.addThenList("Hello"))
      .expectTheRequest("POST", "/api/notes", { text: "Hello" })
      .givenTheServerReplies(201)
      .expectTheResultToBe([])).rejects.toThrow("the requests of the adapter");
  });

  test("a call that fails, when the test expects a result or its end, fails with its error as the cause", async () => {
    const failing = () => notes
      .givenTheCall(adapter => adapter.list())
      .expectTheRequest("GET", "/api/notes")
      .givenTheServerReplies(503);
    await expect(failing().expectTheResultToBe([])).rejects.toStrictEqual(new Error("HttpScenario: the call failed instead of giving a result.", { cause: new Error("HTTP 503") }));
    await expect(failing().expectTheCallToEnd()).rejects.toStrictEqual(new Error("HttpScenario: the call failed instead of ending.", { cause: new Error("HTTP 503") }));
  });

  test("a call that gives a result, when the test expects an error, fails with the result", async () => {
    await expect(notes
      .givenTheCall(adapter => adapter.list())
      .expectTheRequest("GET", "/api/notes")
      .givenTheServerReplies(200, { notes: ["Hello"] })
      .expectTheErrorToBe(new Error("HTTP 503"))).rejects.toThrow('HttpScenario: the call gave a result instead of an error: ["Hello"]');
  });

  test("a reply needs a request before it", () => {
    expect(() => notes.givenTheCall(adapter => adapter.list()).givenTheServerReplies(200)).toThrow("HttpScenario: call expectTheRequest(...) before each givenTheServerReplies(...).");
  });

  test("a request takes one reply", () => {
    expect(() => notes
      .givenTheCall(adapter => adapter.list())
      .expectTheRequest("GET", "/api/notes")
      .givenTheServerReplies(200)
      .givenTheServerReplies(200)).toThrow("HttpScenario: call expectTheRequest(...) before each givenTheServerReplies(...).");
  });

  test("each request needs its reply", async () => {
    await expect(notes
      .givenTheCall(adapter => adapter.list())
      .expectTheRequest("GET", "/api/notes")
      .expectTheResultToBe([])).rejects.toThrow("HttpScenario: give the reply to GET /api/notes with givenTheServerReplies(...).");
  });

  test("an address of another host is checked as the adapter writes it", async () => {
    await httpScenario(fetcher => fetcher)
      .givenTheCall(async fetcher => (await fetcher("https://api.example.test/notes?page=2")).status)
      .expectTheRequest("GET", "https://api.example.test/notes?page=2")
      .givenTheServerReplies(204)
      .expectTheResultToBe(204);
  });
});
