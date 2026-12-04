import { describe, expect, test } from "vitest";
import { messageOf } from "./messageOf.js";

describe("the message of what a catch gets", () => {
  test("an error gives its message", () => {
    expect(messageOf(new TypeError("fetch failed"))).toBe("fetch failed");
  });

  test("anything else that a program throws gives its text", () => {
    expect([messageOf("down"), messageOf(404), messageOf(undefined), messageOf({ reason: "x" })]).toEqual(["down", "404", "undefined", "[object Object]"]);
  });
});
