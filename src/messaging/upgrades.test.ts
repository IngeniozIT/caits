import { describe, expect, test } from "vitest";
import { offerUpgrade, upgradeOf, type Upgrade } from "./upgrades.js";

describe("the upgrade that the server offers with a request", () => {
  test("a request that the server offers to upgrade gives its offer; another request gives none", () => {
    const offer: Upgrade = { accept: () => ({ send: () => {}, close: () => {} }) };
    const request = new Request("http://localhost/socket");
    offerUpgrade(request, offer);
    expect([upgradeOf(request), upgradeOf(new Request("http://localhost/"))]).toEqual([offer, undefined]);
  });

  test("a value that is not an offer of the server, which other code wrote under its name, is no offer", () => {
    for (const value of [null, "upgrade", { accept: "yes" }]) {
      const request = new Request("http://localhost/socket");
      Object.defineProperty(request, Symbol.for("caits.upgrade"), { value });
      expect(upgradeOf(request)).toBeUndefined();
    }
  });
});
