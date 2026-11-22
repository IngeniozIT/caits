import { describe, expect, test, vi } from "vitest";
import { Token } from "../Token.js";
import { bind, FrontendContainer, type Binding } from "./FrontendContainer.js";

interface Clock { now(): string }
const Clock = new Token<Clock>();
class FixedClock implements Clock {
  now(): string { return "noon"; }
}
class Engine {}
class Car {
  constructor(readonly engine: Engine, readonly clock: Clock) {}
}
class Greeter {
  constructor(readonly greeting: string, readonly clock: Clock) {}
}
class Garage {
  constructor(readonly car: Car, readonly opening = "9:00") {}
}
class Radio {
  constructor(readonly clock: Clock = { now: () => "default" }, readonly station?: string) {}
}
class Truck extends Car {}
type Limit = number;
export const Limit = 3; // exported: only the code that the plugin writes after Gauge reads it
class Gauge {
  constructor(readonly limit: Limit) {}
}
class Chicken {
  constructor(readonly egg: Egg) {}
}
class Egg {
  constructor(readonly chicken: Chicken) {}
}
const hidden = () => class Hidden { constructor(readonly name: string) {} };
interface Shelf { put(item: string): void }
const Shelf = new Token<Shelf>();
class FileShelf implements Shelf {
  constructor(readonly fileName: string) {}
  put(): void {}
}
class Recorder {
  constructor(readonly binding: Binding) {}
}
class Counted {
  static made = 0;
  constructor() { Counted.made++; }
}
class Shop {
  constructor(readonly counted: Counted, readonly clock: Clock) {}
}

describe("the container of a frontend context", () => {
  test.for([["a text", "Stryker was here", '"Stryker was here"'], ["nothing", undefined, "undefined"], ["an object without a key", {}, "{}"]])(
    "refuses %s in place of a binding: a di.ts that gives one would lose it without a word",
    ([, entry, shown]) => {
      expect(() => new FrontendContainer([entry] as never)).toThrow(`A di.ts gives bindings, made with bind(Key).to(…), .toValue(…) or .toFactory(…): ${shown as string} is not one`);
    }
  );

  test("builds a class with its dependencies, and with the dependencies of these", () => {
    const car = new FrontendContainer([bind(Clock).to(FixedClock)]).get(Car);
    expect(car.engine).toBeInstanceOf(Engine);
    expect(car.clock.now()).toBe("noon");
  });

  test("gives a value bound to a token", () => {
    const clock = { now: () => "midnight" };
    expect(new FrontendContainer([bind(Clock).toValue(clock)]).get(Clock)).toBe(clock);
  });

  test("gives the values of some parameters by their names, after a class or on the class itself", () => {
    const container = new FrontendContainer([
      bind(Clock).to(FixedClock),
      bind(Greeter).with({ greeting: "Hello" }).with({ greeting: "Hi" }),
      bind(Garage).to(Garage).with({ opening: "8:00" })
    ]);
    expect(container.get(Greeter).greeting).toBe("Hi");
    expect(container.get(Garage).opening).toBe("8:00");
  });

  test("makes a value the first time something needs it, then keeps it; a check makes nothing", () => {
    const make = vi.fn(() => ({ now: () => "dawn" }));
    const container = new FrontendContainer([bind(Clock).toFactory(make)]);
    container.check(Car);
    expect(make).not.toHaveBeenCalled();
    expect(container.get(Car).clock.now()).toBe("dawn");
    expect(container.get(Clock)).toBe(container.get(Car).clock);
    expect(make).toHaveBeenCalledTimes(1);
  });

  test("the last binding of a key wins", () => {
    const clock = { now: () => "midnight" };
    expect(new FrontendContainer([bind(Clock).to(FixedClock), bind(Clock).toValue(clock)]).get(Clock)).toBe(clock);
  });

  test("gives one instance for each key, and a new instance each time it creates a class", () => {
    const container = new FrontendContainer([bind(Clock).to(FixedClock)]);
    expect(container.get(Car)).toBe(container.get(Car));
    expect(container.get(Clock)).toBe(container.get(Clock));
    const created = container.create(Car);
    expect(created).not.toBe(container.create(Car));
    expect(created).not.toBe(container.get(Car));
    expect(created.engine).toBe(container.get(Engine));
  });

  test("an optional parameter keeps its default value when its type has no token, or when nothing is bound to its token", () => {
    const container = new FrontendContainer();
    expect(container.get(Radio).clock.now()).toBe("default");
    expect(container.get(Radio).station).toBeUndefined();
    expect(new FrontendContainer([bind(Clock).to(FixedClock)]).get(Radio).clock.now()).toBe("noon");
    expect(new FrontendContainer([bind(Clock).to(FixedClock)]).get(Garage).opening).toBe("9:00");
  });

  test("a class without a constructor of its own is built with the dependencies of its parent", () => {
    expect(new FrontendContainer([bind(Clock).to(FixedClock)]).get(Truck).engine).toBeInstanceOf(Engine);
  });

  test("checks that it can build a class, without building anything", () => {
    const container = new FrontendContainer([bind(Clock).to(FixedClock)]);
    container.check(Shop);
    expect(Counted.made).toBe(0);
    expect(container.get(Shop).counted).toBeInstanceOf(Counted);
    expect(Counted.made).toBe(1);
    expect(() => new FrontendContainer().check(Shop)).toThrow("Nothing is bound to Shop → Clock");
  });

  test("uses the value it is given for a key from now on, even after it built its own", () => {
    const container = new FrontendContainer([bind(Clock).to(FixedClock)]);
    expect(container.get(Clock).now()).toBe("noon");
    const clock = { now: () => "midnight" };
    expect(container.use(Clock, clock)).toBe(clock);
    expect(container.get(Clock)).toBe(clock);
    expect(container.create(Car).clock).toBe(clock);
    expect(container.get(Radio).clock).toBe(clock);
  });

  describe("says what is wrong", () => {
    test("a token that nothing is bound to, and the way to it", () => {
      expect(() => new FrontendContainer().get(Clock)).toThrow("Nothing is bound to Clock");
      expect(() => new FrontendContainer().get(Car)).toThrow("Nothing is bound to Car → Clock");
    });

    test("a parameter whose type has no token, and how to give its value", () => {
      expect(() => new FrontendContainer([bind(Clock).to(FixedClock)]).get(Greeter)).toThrow("Greeter needs a value for its parameter greeting: give it with bind(Greeter).with({ greeting: … })");
      expect(() => new FrontendContainer().get(Gauge)).toThrow("Gauge needs a value for its parameter limit: its type Limit has no token (export const Limit = new Token<Limit>()), or give it with bind(Gauge).with({ limit: … })");
      expect(new FrontendContainer([bind(Gauge).with({ limit: 5 })]).get(Gauge).limit).toBe(5);
    });

    test("a parameter of the class bound to a port: its value goes after the binding of the port", () => {
      expect(() => new FrontendContainer([bind(Shelf).to(FileShelf)]).get(Shelf)).toThrow("Shelf needs a value for its parameter fileName: give it with bind(Shelf).to(FileShelf).with({ fileName: … })");
      expect(new FrontendContainer([bind(Shelf).to(FileShelf).with({ fileName: "shelf.json" })]).get(Shelf)).toEqual(new FileShelf("shelf.json"));
    });

    test("a type whose module declares no token, as a port without its token: the error names the type", () => {
      expect(() => new FrontendContainer().get(Recorder)).toThrow("Recorder needs a value for its parameter binding: its type Binding has no token (export const Binding = new Token<Binding>()), or give it with bind(Recorder).with({ binding: … })");
    });

    test("a value for a parameter that the class does not have", () => {
      expect(() => new FrontendContainer([bind(Engine).with({ power: 1 })]).get(Engine)).toThrow("Engine has no parameter named power");
      expect(() => new FrontendContainer([bind(Clock).to(FixedClock), bind(Car).with({ engine: new Engine(), wheels: 4 })]).get(Car)).toThrow("Car has no parameter named wheels");
    });

    test("classes that need each other", () => {
      expect(() => new FrontendContainer().get(Chicken)).toThrow("Circular dependency: Chicken → Egg → Chicken");
    });

    test("a class whose dependencies the build did not write", () => {
      expect(() => new FrontendContainer().create(hidden())).toThrow("Hidden declares no dependencies: the build must run the dependencies plugin");
    });
  });
});
