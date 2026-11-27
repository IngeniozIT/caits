import { describe, expect, test } from "vitest";
import { settled, type Loadable } from "./Loadable.js";

describe("settled", () => {
  test.for<[Loadable<number>, unknown]>([
    [{ status: "loaded", data: 3 }, { status: "loaded", data: 3 }],
    [{ status: "failed", detail: "This model is not in the list." }, { status: "failed", detail: "This model is not in the list." }],
    [{ status: "failed", detail: undefined }, { status: "failed", detail: undefined }]
  ])("%o gives %o", ([loadable, expected]) => {
    expect(settled(loadable)).toEqual(expected);
  });
});
