import { describe, expect, test } from "vitest";
import { FakeMessageBus } from "./FakeMessageBus.js";
import { flushPromises } from "./time.js";

class Ask { constructor(readonly value: number) {} }
class Nested { constructor(readonly content: { tags: string[]; at: Date }) {} }
class Sparse { constructor(fields: Record<string, unknown>) { Object.assign(this, fields); } }
class Impostor { constructor(readonly value: number) {} }

describe("a fake message bus", () => {
  test("answers an expected message with what it was told", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    bus.replyToTheLast("one");
    await expect(bus.send(new Ask(1))).resolves.toBe("one");
    expect(() => bus.verify()).not.toThrow();
  });

  test("fails an expected message with the error it was told", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    bus.failTheLast(new Error("refused"));
    await expect(bus.send(new Ask(1))).rejects.toThrow("refused");
    expect(() => bus.verify()).not.toThrow();
  });

  test("gives each answer to the message it was announced for, whatever the order they come in", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    bus.replyToTheLast("one");
    bus.expect(new Ask(2));
    bus.failTheLast(new Error("two refused"));
    await expect(bus.send(new Ask(2))).rejects.toThrow("two refused");
    await expect(bus.send(new Ask(1))).resolves.toBe("one");
    expect(() => bus.verify()).not.toThrow();
  });

  test("refuses a message nobody expected, says what it was, and fails when verified", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    bus.replyToTheLast("one");
    await expect(bus.send(new Ask(2))).rejects.toThrow('nobody expected: Ask {"value":2} (still expected: {"value":1})');
    expect(() => bus.verify()).toThrow('messages the application sent although nobody expected them: [{"value":2}]');
  });

  test("a message of another class with the same fields is not the expected one", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    bus.replyToTheLast("one");
    await expect(bus.send(new Impostor(1))).rejects.toThrow("nobody expected");
  });

  test("an expected message that was never sent is reported", () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    expect(() => bus.verify()).toThrow('messages the application was expected to send: [{"value":1}]');
  });

  test("a message is expected as many times as it was announced", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    bus.replyToTheLast("one");
    await bus.send(new Ask(1));
    await expect(bus.send(new Ask(1))).rejects.toThrow("nobody expected");
  });

  test("an expected message that is sent without anything prepared for its answer fails, and says so", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    await expect(bus.send(new Ask(1))).rejects.toThrow("Nothing is prepared for the application to be answered: Ask");
    expect(() => bus.verify()).not.toThrow();
  });

  test("publishes the events of a message to its listener when the message comes, before it answers it", async () => {
    const heard: unknown[] = [];
    const bus = new FakeMessageBus(event => { heard.push(event); });
    bus.expect(new Ask(1));
    bus.publishTheLast([new Ask(10), new Ask(11)]);
    bus.replyToTheLast("one");

    const answer = bus.send(new Ask(1));
    expect(heard).toStrictEqual([new Ask(10), new Ask(11)]);
    await expect(answer).resolves.toBe("one");
  });

  test("without a listener, the events of a message go nowhere: the message is answered all the same", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    bus.publishTheLast([new Ask(10)]);
    bus.replyToTheLast("one");
    await expect(bus.send(new Ask(1))).resolves.toBe("one");
  });

  test("an answer needs a message expected before it", () => {
    const bus = new FakeMessageBus();
    expect(() => bus.replyToTheLast("one")).toThrow("Say which message is expected before saying how the application replies.");
    expect(() => bus.failTheLast(new Error("x"))).toThrow("before saying how the application fails.");
    expect(() => bus.publishTheLast([])).toThrow("before saying how the application publishes.");
    expect(() => bus.keepTheLastRunning()).toThrow("before saying how the application keeps running.");
  });

  test("the application may never be answered: its handler keeps running", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    bus.keepTheLastRunning();
    let answered = false;
    void bus.send(new Ask(1)).then(() => { answered = true; }, () => { answered = true; });
    await flushPromises();
    expect(answered).toBe(false);
    expect(() => bus.verify()).not.toThrow();
  });

  test("a field of the expected message may be a matcher of Vitest, which the field of the message that comes must match", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(expect.any(Number) as number));
    bus.replyToTheLast("any");
    bus.expect(new Nested({ tags: [expect.stringMatching(/^a/) as string], at: new Date(0) }));
    bus.replyToTheLast("nested");
    bus.expect(new Sparse({ value: null }));
    bus.replyToTheLast("null");
    await expect(bus.send(new Nested({ tags: ["b"], at: new Date(0) }))).rejects.toThrow("nobody expected");
    await expect(bus.send(new Sparse({ value: 1 }))).rejects.toThrow("nobody expected");
    await expect(bus.send(new Nested({ tags: ["abc"], at: new Date(0) }))).resolves.toBe("nested");
    await expect(bus.send(new Ask(7))).resolves.toBe("any");
    await expect(bus.send(new Sparse({ value: null }))).resolves.toBe("null");
  });

  test("messages are compared by their content, down to nested values and dates", async () => {
    const bus = new FakeMessageBus();
    const at = (day: number) => new Date(Date.UTC(2026, 0, day));
    bus.expect(new Nested({ tags: ["a", "b"], at: at(1) }));
    bus.replyToTheLast("one");
    await expect(bus.send(new Nested({ tags: ["a", "c"], at: at(1) }))).rejects.toThrow("nobody expected");
    await expect(bus.send(new Nested({ tags: ["a", "b"], at: at(2) }))).rejects.toThrow("nobody expected");
    await expect(bus.send(new Nested({ tags: ["a"], at: at(1) }))).rejects.toThrow("nobody expected");
    await expect(bus.send(new Nested({ tags: ["a", "b"], at: at(1) }))).resolves.toBe("one");
  });

  test("a Map or a Set is compared by its content: its entries, whose values are compared by their content, and its size", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Sparse({ scores: new Map([["ada", { points: 3 }]]), tags: new Set([1, { name: "x" }]) }));
    bus.replyToTheLast("one");
    const sent = (scores: Map<string, unknown>, tags: Set<unknown>) => bus.send(new Sparse({ scores, tags }));
    await expect(sent(new Map([["ada", { points: 4 }]]), new Set([1, { name: "x" }]))).rejects.toThrow("nobody expected");
    await expect(sent(new Map([["bob", { points: 3 }]]), new Set([1, { name: "x" }]))).rejects.toThrow("nobody expected");
    await expect(sent(new Map([["ada", { points: 3 }], ["bob", { points: 3 }]]), new Set([1, { name: "x" }]))).rejects.toThrow("nobody expected");
    await expect(sent(new Map([["ada", { points: 3 }]]), new Set([1, { name: "y" }]))).rejects.toThrow("nobody expected");
    await expect(sent(new Map([["ada", { points: 3 }]]), new Set([1, { name: "x" }, 2]))).rejects.toThrow("nobody expected");
    await expect(sent(new Map([["ada", { points: 3 }]]), new Set([{ name: "x" }, 1]))).resolves.toBe("one");
  });

  test("a Map is compared entry by entry: a single entry that differs among others makes another message", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Sparse({ scores: new Map([["ada", 3], ["bob", 5]]) }));
    bus.replyToTheLast("one");
    await expect(bus.send(new Sparse({ scores: new Map([["ada", 3], ["bob", 6]]) }))).rejects.toThrow("nobody expected");
    await expect(bus.send(new Sparse({ scores: new Map([["ada", 3], ["bob", 5]]) }))).resolves.toBe("one");
  });

  test("a message with more fields than the expected one is not the expected one", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Sparse({ a: 1 }));
    bus.replyToTheLast("one");
    await expect(bus.send(new Sparse({ a: 1, b: 2 }))).rejects.toThrow("nobody expected");
    await expect(bus.send(new Sparse({ a: 1 }))).resolves.toBe("one");
  });

  test("an unexpected message lists only the messages still expected, separated by commas, or says there are none", async () => {
    const bus = new FakeMessageBus();
    await expect(bus.send(new Ask(9))).rejects.toThrow('(still expected: none)');
    bus.expect(new Ask(1));
    bus.replyToTheLast("one");
    bus.expect(new Ask(2));
    bus.replyToTheLast("two");
    bus.expect(new Ask(3));
    bus.replyToTheLast("three");
    await bus.send(new Ask(1));
    await expect(bus.send(new Ask(9))).rejects.toThrow('(still expected: {"value":2}, {"value":3})');
  });

  test("verifying reports on separate lines both what was unexpected and what never came", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    await bus.send(new Ask(2)).catch(() => undefined);
    expect(() => bus.verify()).toThrow(
      'messages the application sent although nobody expected them: [{"value":2}]\n' +
      'messages the application was expected to send: [{"value":1}]'
    );
  });

  test("once the client left, passes when each message that came had the signal of its request, which aborted; a message that never came does not count", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    bus.replyToTheLast("one");
    bus.expect(new Ask(2));
    const request = new AbortController();
    await bus.send(new Ask(1), { signal: request.signal });
    request.abort();
    expect(() => bus.verifyLeft()).not.toThrow();
  });

  test("once the client left, reports a message whose signal did not abort, by its class and its content", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    bus.replyToTheLast("one");
    await bus.send(new Ask(1), { signal: new AbortController().signal });
    expect(() => bus.verifyLeft()).toThrow('the signal that went with Ask {"value":1} did not abort when the client left');
  });

  test("once the client left, reports a message that came without the signal of its request", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    bus.replyToTheLast("one");
    await bus.send(new Ask(1));
    expect(() => bus.verifyLeft()).toThrow('the application sent Ask {"value":1} without the signal of its request: its handler cannot see the client leave');
  });

  test("once the client left, reports each message on a line of its own", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    bus.replyToTheLast("one");
    bus.expect(new Ask(2));
    bus.replyToTheLast("two");
    await bus.send(new Ask(1));
    await bus.send(new Ask(2), { signal: new AbortController().signal });
    expect(() => bus.verifyLeft()).toThrow(
      'the application sent Ask {"value":1} without the signal of its request: its handler cannot see the client leave\n' +
      'the signal that went with Ask {"value":2} did not abort when the client left'
    );
  });
});
