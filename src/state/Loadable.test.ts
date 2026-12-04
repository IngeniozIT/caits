import { describe, expect, test } from "vitest";
import { settled, type Loadable } from "./Loadable.js";

describe("settled", () => {
  test.for<[string, Loadable<number>, unknown]>([
    ["a loaded answer", { status: "loaded", data: 3 }, { status: "loaded", data: 3 }],
    ["a refusal with its detail", { status: "failed", detail: "This model is not in the list." }, { status: "failed", detail: "This model is not in the list." }],
    ["a failure without detail", { status: "failed", detail: undefined }, { status: "failed", detail: undefined }]
  ])("%s is settled as it came back", ([, loadable, expected]) => {
    expect(settled(loadable)).toEqual(expected);
  });

  test("data that nobody asked for yet, or whose answer is on its way, is not settled", () => {
    expect([settled({ status: "idle" }), settled({ status: "loading" })]).toEqual([undefined, undefined]);
  });
});
