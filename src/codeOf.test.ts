import { describe, expect, test } from "vitest";
import { codeOf } from "./codeOf.js";

describe("the code of what a catch gets", () => {
  test("an error of Node gives its code; an error without a code, or anything else, none", () => {
    expect(codeOf(Object.assign(new Error("no such file"), { code: "ENOENT" }))).toBe("ENOENT");
    expect([codeOf(new Error("x")), codeOf(Object.assign(new Error("x"), { code: 3 })), codeOf({ code: "ENOENT" }), codeOf(undefined)]).toEqual([undefined, undefined, undefined, undefined]);
  });
});
