import { describe, expect, test } from "vitest";
import { detailOf, Refusal } from "./Refusal.js";

describe("a refusal that the user can read", () => {
  test("is an error whose message is its detail", () => {
    const refusal = new Refusal("This model is not in the list of the llm-hub.");

    expect(refusal).toBeInstanceOf(Error);
    expect([refusal.name, refusal.message, refusal.detail]).toEqual(["Refusal", "This model is not in the list of the llm-hub.", "This model is not in the list of the llm-hub."]);
  });

  test("a refusal gives its detail to a catch", () => {
    expect(detailOf(new Refusal("A message cannot be empty."))).toBe("A message cannot be empty.");
  });

  test("any other failure gives no detail to a catch", () => {
    expect([detailOf(new TypeError("Failed to fetch")), detailOf(new Error("HTTP 503")), detailOf("down"), detailOf(undefined)]).toEqual([undefined, undefined, undefined, undefined]);
  });
});
