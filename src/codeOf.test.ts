import { describe, expect, test } from "vitest";
import { codeOf } from "./codeOf.js";

describe("the code of what a catch gets", () => {
  test("an error of Node gives its code", () => {
    expect(codeOf(Object.assign(new Error("no such file"), { code: "ENOENT" }))).toBe("ENOENT");
  });

  test("an error without a code gives none", () => {
    expect(codeOf(new Error("x"))).toBeUndefined();
  });

  test("an error whose code is not a string gives none", () => {
    expect(codeOf(Object.assign(new Error("x"), { code: 3 }))).toBeUndefined();
  });

  test("anything that is not an error gives none, even with a code", () => {
    expect([codeOf({ code: "ENOENT" }), codeOf(undefined)]).toEqual([undefined, undefined]);
  });
});
