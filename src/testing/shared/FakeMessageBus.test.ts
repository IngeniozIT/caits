import { describe, expect, test } from "vitest";
import { FakeMessageBus } from "./FakeMessageBus.js";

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
    await expect(bus.send(new Ask(2))).rejects.toThrow(new Error('The application sent a message nobody expected: Ask {"value":2} (still expected: {"value":1})'));
    await bus.send(new Ask(1));
    expect(() => bus.verify()).toThrow(new Error('messages the application sent although nobody expected them: [{"value":2}]'));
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
    expect(() => bus.verify()).toThrow(new Error('messages the application was expected to send: [{"value":1}]'));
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
    await expect(bus.send(new Ask(1))).rejects.toThrow(new Error("Nothing is prepared for the application to be answered: Ask"));
    expect(() => bus.verify()).not.toThrow();
  });

  test("an answer needs a message expected before it", () => {
    const bus = new FakeMessageBus();
    expect(() => bus.replyToTheLast("one")).toThrow(new Error("Say which message is expected before saying how the application replies."));
    expect(() => bus.failTheLast(new Error("x"))).toThrow(new Error("Say which message is expected before saying how the application fails."));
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

  test("a Map entry whose value is undefined is not the same as an entry of another key", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Sparse({ scores: new Map([["ada", undefined]]) }));
    bus.replyToTheLast("one");
    await expect(bus.send(new Sparse({ scores: new Map([["bob", undefined]]) }))).rejects.toThrow("nobody expected");
    await expect(bus.send(new Sparse({ scores: new Map([["ada", undefined]]) }))).resolves.toBe("one");
  });

  test("a message with more fields than the expected one is not the expected one", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Sparse({ a: 1 }));
    bus.replyToTheLast("one");
    await expect(bus.send(new Sparse({ a: 1, b: 2 }))).rejects.toThrow("nobody expected");
    await expect(bus.send(new Sparse({ a: 1 }))).resolves.toBe("one");
  });

  test("a message with as many fields as the expected one, but under other names, is not the expected one", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Sparse({ a: undefined }));
    bus.replyToTheLast("one");
    await expect(bus.send(new Sparse({ b: undefined }))).rejects.toThrow("nobody expected");
    await expect(bus.send(new Sparse({ a: undefined }))).resolves.toBe("one");
  });

  test("a field that is null is not the same as an object, in the expected message or in the message that comes", async () => {
    const objectFirst = new FakeMessageBus();
    objectFirst.expect(new Sparse({ value: {} }));
    objectFirst.replyToTheLast("object");
    objectFirst.expect(new Sparse({ value: null }));
    objectFirst.replyToTheLast("null");
    const nullFirst = new FakeMessageBus();
    nullFirst.expect(new Sparse({ value: null }));
    nullFirst.replyToTheLast("null");
    nullFirst.expect(new Sparse({ value: {} }));
    nullFirst.replyToTheLast("object");

    await expect(objectFirst.send(new Sparse({ value: null }))).resolves.toBe("null");
    await expect(nullFirst.send(new Sparse({ value: {} }))).resolves.toBe("object");
  });

  test("an unexpected message lists only the messages still expected, separated by commas, or says there are none", async () => {
    const bus = new FakeMessageBus();
    await expect(bus.send(new Ask(9))).rejects.toThrow(new Error('The application sent a message nobody expected: Ask {"value":9} (still expected: none)'));
    bus.expect(new Ask(1));
    bus.replyToTheLast("one");
    bus.expect(new Ask(2));
    bus.replyToTheLast("two");
    bus.expect(new Ask(3));
    bus.replyToTheLast("three");
    await bus.send(new Ask(1));
    await expect(bus.send(new Ask(9))).rejects.toThrow(new Error('The application sent a message nobody expected: Ask {"value":9} (still expected: {"value":2}, {"value":3})'));
  });

  test("verifying reports on separate lines both what was unexpected and what never came", async () => {
    const bus = new FakeMessageBus();
    bus.expect(new Ask(1));
    await bus.send(new Ask(2)).catch(() => undefined);
    expect(() => bus.verify()).toThrow(new Error(
      'messages the application sent although nobody expected them: [{"value":2}]\n' +
      'messages the application was expected to send: [{"value":1}]'
    ));
  });
});
