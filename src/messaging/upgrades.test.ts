import { describe, expect, test } from "vitest";
import { offerUpgrade, upgradeOf, type Upgrade } from "./upgrades.js";

describe("the upgrade that the server offers with a request", () => {
  test("a request that the server offers to upgrade gives its offer", () => {
    const offer: Upgrade = { accept: () => ({ send: () => {}, close: () => {} }) };
    const request = new Request("http://localhost/socket");
    offerUpgrade(request, offer);
    expect(upgradeOf(request)).toBe(offer);
  });

  test("a request without an offer of the server gives none, nor a value that other code wrote under its name", () => {
    expect(upgradeOf(new Request("http://localhost/"))).toBeUndefined();
    for (const value of [null, "upgrade", { accept: "yes" }]) {
      const request = new Request("http://localhost/socket");
      Object.defineProperty(request, Symbol.for("caits.upgrade"), { value });
      expect(upgradeOf(request)).toBeUndefined();
    }
  });
});
