import { describe, expect, test } from "vitest";
import { messageOf } from "./messageOf.js";

describe("the message of what a catch gets", () => {
  test("an error gives its message; anything else, its text", () => {
    expect(messageOf(new TypeError("fetch failed"))).toBe("fetch failed");
    expect([messageOf("down"), messageOf(404), messageOf(undefined), messageOf({ reason: "x" })]).toEqual(["down", "404", "undefined", "[object Object]"]);
  });
});
