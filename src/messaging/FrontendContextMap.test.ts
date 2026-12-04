import { describe, expect, test } from "vitest";
import { eventsFor, share, when } from "./FrontendContextMap.js";

class NameGiven {
  readonly type = "shared.name-given" as const;
  constructor(readonly name: string) {}
}
class GreetingAsked {
  readonly type = "greetings.asked" as const;
  constructor(readonly name: string) {}
}
class NameShown {
  readonly type = "greetings.name-shown" as const;
  constructor(readonly name: string) {}
}

describe("the context map of a frontend context", () => {
  test("a line that shares turns an event of the context into events of shared", () => {
    const map = [when(NameGiven, event => [new NameShown(event.name)]), share(GreetingAsked, event => [new NameGiven(event.name)])];

    expect(eventsFor(map, new GreetingAsked("Ada"))).toStrictEqual([new NameGiven("Ada")]);
  });

  test("a line that hears turns an event of shared into events of the context", () => {
    const map = [when(NameGiven, event => [new NameShown(event.name)]), share(GreetingAsked, event => [new NameGiven(event.name)])];

    expect(eventsFor(map, new NameGiven("Ada"))).toStrictEqual([new NameShown("Ada")]);
  });

  test("a line says whether it hears shared or shares with it: the kernel reads the first on the shared bus, the second on the bus of the context", () => {
    expect(when(NameGiven, () => [])).toMatchObject({ shares: false, event: NameGiven });
    expect(share(GreetingAsked, () => [])).toMatchObject({ shares: true, event: GreetingAsked });
  });
});
