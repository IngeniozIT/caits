import { describe, expect, test } from "vitest";
import { answer, answerOf, giveAnswers } from "./ErrorResponses.js";
import { Request } from "./Request.js";

class NoteMissingError extends Error {
  constructor(readonly id: string) { super(`No note ${id}`); }
}
class NoteArchivedError extends NoteMissingError {}
class NoteLockedError extends Error {}

const request = new Request(new globalThis.Request("http://localhost/notes/n1"));

/** The status and the text of a response, or nothing. */
async function read(response: Response | Promise<Response> | undefined): Promise<[number, string] | undefined> {
  const answered = await response;
  return answered && [answered.status, await answered.text()];
}

describe("the error responses of a context", () => {
  test("a line answers an error of its class, or of a class that extends it: its function gets the error with its type, and the request", async () => {
    const line = answer(NoteMissingError, (error, asked) => new Response(`${error.id} at ${asked?.url}`, { status: 404 }));

    expect(await read(line.response(new NoteMissingError("n1"), request))).toEqual([404, "n1 at http://localhost/notes/n1"]);
    expect(await read(line.response(new NoteArchivedError("n2"), request))).toEqual([404, "n2 at http://localhost/notes/n1"]);
  });

  test("an event controller, which answers no request, gets the response of the first line that answers the error: the line gets no request", async () => {
    const asked: unknown[] = [];
    const controller = {};
    giveAnswers(controller, [answer(NoteMissingError, (error, given) => { asked.push(given); return new Response(error.id, { status: 404 }); })]);

    expect(await read(answerOf(controller, new NoteMissingError("n1")))).toEqual([404, "n1"]);
    expect(asked).toEqual([undefined]);
  });

  test("a line gives no response to an error of another class", () => {
    const line = answer(NoteMissingError, () => new Response("missing", { status: 404 }));

    expect(line.response(new NoteLockedError(), request)).toBeUndefined();
  });

  test("a line names the class of the errors that it answers", () => {
    expect(answer(NoteMissingError, () => new Response("missing", { status: 404 })).error).toBe(NoteMissingError);
  });

  test("a controller gets the response of the first line of its context that answers the error, in their order, also a response that comes later", async () => {
    const controller = {};
    giveAnswers(controller, [
      answer(NoteLockedError, () => new Response("locked", { status: 423 })),
      answer(NoteArchivedError, () => Promise.resolve(new Response("archived", { status: 410 }))),
      answer(NoteMissingError, () => new Response("missing", { status: 404 }))
    ]);

    expect(await read(answerOf(controller, new NoteArchivedError("n1"), request))).toEqual([410, "archived"]);
    expect(await read(answerOf(controller, new NoteMissingError("n1"), request))).toEqual([404, "missing"]);
    expect(await read(answerOf(controller, new NoteLockedError(), request))).toEqual([423, "locked"]);
  });

  test("a controller gets no response for an error that no line of its context answers", () => {
    const given = {};
    giveAnswers(given, [answer(NoteLockedError, () => new Response("locked", { status: 423 }))]);

    expect(answerOf(given, new NoteMissingError("n1"), request)).toBeUndefined();
  });

  test("a controller gets no response before the backend gives it its lines", () => {
    expect(answerOf({}, new NoteLockedError(), request)).toBeUndefined();
  });

  test("each controller answers with the lines that it got, and the last lines that it got replace the others", async () => {
    const [notes, tags] = [{}, {}];
    giveAnswers(notes, [answer(NoteLockedError, () => new Response("first", { status: 423 }))]);
    giveAnswers(notes, [answer(NoteLockedError, () => new Response("notes", { status: 423 }))]);
    giveAnswers(tags, [answer(NoteLockedError, () => new Response("tags", { status: 409 }))]);

    expect(await read(answerOf(notes, new NoteLockedError(), request))).toEqual([423, "notes"]);
    expect(await read(answerOf(tags, new NoteLockedError(), request))).toEqual([409, "tags"]);
  });
});
