import { describe, expect, test, vi } from "vitest";
import { Token } from "../Token.js";
import { bind, Container, type Binding } from "./Container.js";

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
/** What the resources released, in order. */
const released: string[] = [];
class Pool implements AsyncDisposable {
  async [Symbol.asyncDispose](): Promise<void> { released.push("pool"); }
}
class Cache implements Disposable {
  constructor(readonly pool: Pool) {}
  [Symbol.dispose](): void { released.push("cache"); }
}
class Server implements AsyncDisposable {
  constructor(readonly cache: Cache) {}
  async [Symbol.asyncDispose](): Promise<void> { released.push("server"); }
}
/** Needs the clock of a request: a scope that binds a clock builds it for itself. */
class Session implements Disposable {
  constructor(readonly clock: Clock) {}
  [Symbol.dispose](): void { released.push("session"); }
}
class Visit implements AsyncDisposable {
  constructor(readonly session: Session) {}
  async [Symbol.asyncDispose](): Promise<void> { released.push("visit"); }
}
/** Two engines, which nobody binds: one, built once. */
class Pair {
  constructor(readonly left: Engine, readonly right: Engine) {}
}
/** Takes the clock of a request when there is one. */
class Watch {
  constructor(readonly clock?: Clock) {}
}
type Socket = { readonly [Symbol.asyncDispose]: () => Promise<void> };
const Socket = new Token<Socket>();
const socket = (name: string): Socket => ({ [Symbol.asyncDispose]: async () => { released.push(name); } });
const broken = (message: string) => ({ [Symbol.asyncDispose]: async () => { throw new Error(message); } });

describe("a container", () => {
  test.for([["a text", "Stryker was here", '"Stryker was here"'], ["nothing", undefined, "undefined"], ["an object without a key", {}, "{}"]])(
    "refuses %s in place of a binding: a di.ts that gives one would lose it without a word",
    ([, entry, shown]) => {
      expect(() => new Container([entry] as never)).toThrow(`A di.ts gives bindings, made with bind(Key).to(…), .toValue(…) or .toFactory(…): ${shown as string} is not one`);
    }
  );

  test("builds a class with its dependencies, and with the dependencies of these", () => {
    const car = new Container([bind(Clock).to(FixedClock)]).get(Car);
    expect(car.engine).toBeInstanceOf(Engine);
    expect(car.clock.now()).toBe("noon");
  });

  test("gives a value bound to a token", () => {
    const clock = { now: () => "midnight" };
    expect(new Container([bind(Clock).toValue(clock)]).get(Clock)).toBe(clock);
  });

  test("gives the values of some parameters by their names, after a class or on the class itself", () => {
    const container = new Container([
      bind(Clock).to(FixedClock),
      bind(Greeter).with({ greeting: "Hello" }).with({ greeting: "Hi" }),
      bind(Garage).to(Garage).with({ opening: "8:00" })
    ]);
    expect(container.get(Greeter).greeting).toBe("Hi");
    expect(container.get(Garage).opening).toBe("8:00");
  });

  test("makes a value the first time something needs it, then keeps it; a check makes nothing", () => {
    const make = vi.fn(() => ({ now: () => "dawn" }));
    const container = new Container([bind(Clock).toFactory(make)]);
    container.check(Car);
    expect(make).not.toHaveBeenCalled();
    expect(container.get(Car).clock.now()).toBe("dawn");
    expect(container.get(Clock)).toBe(container.get(Car).clock);
    expect(make).toHaveBeenCalledTimes(1);
  });

  test("the last binding of a key wins", () => {
    const clock = { now: () => "midnight" };
    expect(new Container([bind(Clock).to(FixedClock), bind(Clock).toValue(clock)]).get(Clock)).toBe(clock);
  });

  test("gives one instance for each key, and a new instance each time it creates a class", () => {
    const container = new Container([bind(Clock).to(FixedClock)]);
    expect(container.get(Car)).toBe(container.get(Car));
    expect(container.get(Clock)).toBe(container.get(Clock));
    const created = container.create(Car);
    expect(created).not.toBe(container.create(Car));
    expect(created).not.toBe(container.get(Car));
    expect(created.engine).toBe(container.get(Engine));
  });

  test("an optional parameter keeps its default value when its type has no token, or when nothing is bound to its token", () => {
    const container = new Container();
    expect(container.get(Radio).clock.now()).toBe("default");
    expect(container.get(Radio).station).toBeUndefined();
    expect(new Container([bind(Clock).to(FixedClock)]).get(Radio).clock.now()).toBe("noon");
    expect(new Container([bind(Clock).to(FixedClock)]).get(Garage).opening).toBe("9:00");
  });

  test("a class without a constructor of its own is built with the dependencies of its parent", () => {
    expect(new Container([bind(Clock).to(FixedClock)]).get(Truck).engine).toBeInstanceOf(Engine);
  });

  test("checks that it can build a class, without building anything", () => {
    const container = new Container([bind(Clock).to(FixedClock)]);
    container.check(Shop);
    expect(Counted.made).toBe(0);
    expect(container.get(Shop).counted).toBeInstanceOf(Counted);
    expect(Counted.made).toBe(1);
    expect(() => new Container().check(Shop)).toThrow("Nothing is bound to Shop → Clock");
  });

  test("tells which keys a binding covers", () => {
    const container = new Container([bind(Clock).to(FixedClock)]);
    expect(container.has(Clock)).toBe(true);
    expect(container.has(Car)).toBe(false);
  });

  test("uses the value it is given for a key from now on, even after it built its own", () => {
    const container = new Container([bind(Clock).to(FixedClock)]);
    expect(container.get(Clock).now()).toBe("noon");
    const clock = { now: () => "midnight" };
    expect(container.use(Clock, clock)).toBe(clock);
    expect(container.get(Clock)).toBe(clock);
    expect(container.create(Car).clock).toBe(clock);
    expect(container.has(Clock)).toBe(true);
  });

  describe("a child container, for a narrower life", () => {
    test("asks its parent for what it does not bind: the parent builds it once for all its children", () => {
      const parent = new Container([bind(Clock).to(FixedClock)]);
      const first = parent.child([bind(Greeter).with({ greeting: "Hi" })]);
      const second = parent.child([]);
      expect(first.get(Greeter).clock).toBe(parent.get(Clock));
      expect(second.get(Clock)).toBe(parent.get(Clock));
      expect([first.has(Clock), first.has(Greeter), parent.has(Greeter)]).toEqual([true, true, false]);
    });

    test("its own bindings come first", () => {
      const clock = { now: () => "midnight" };
      const parent = new Container([bind(Clock).to(FixedClock)]);
      expect(parent.child([bind(Clock).toValue(clock)]).get(Car).clock).toBe(clock);
      expect(parent.get(Clock).now()).toBe("noon");
    });

    test("builds and keeps for itself a class that nobody binds", () => {
      const parent = new Container([bind(Clock).to(FixedClock)]);
      const child = parent.child([]);
      expect(child.get(Engine)).toBe(child.get(Engine));
      expect(child.get(Engine)).not.toBe(parent.get(Engine));
    });

    test("sees what its parent uses from now on", () => {
      const parent = new Container([bind(Clock).to(FixedClock)]);
      const child = parent.child([]);
      const clock = parent.use(Clock, { now: () => "midnight" });
      expect(child.get(Clock)).toBe(clock);
    });

    test("what the parent binds never depends on what only the child binds", () => {
      const child = new Container([bind(Car).to(Car)]).child([bind(Clock).to(FixedClock)]);
      expect(() => child.get(Car)).toThrow("Nothing is bound to Car → Clock");
      expect(() => child.check(Shop)).not.toThrow();
    });
  });

  describe("the scope of a request, a child that lives as long as its request", () => {
    test("asks its parent for a class that nobody binds, when the class needs nothing that the scope binds: one instance for every request", () => {
      const parent = new Container([bind(Pool).to(Pool)]);
      const first = parent.scope([bind(Clock).to(FixedClock)]);
      const second = parent.scope([]);
      expect(first.get(Engine)).toBe(second.get(Engine));
      expect(first.get(Server)).toBe(parent.get(Server));
      expect(first.create(Garage).car.engine).toBe(parent.get(Engine));
      // A parameter without a token, and a class that two parameters need, ask nothing of the scope.
      const third = parent.scope([]);
      expect(third.get(Radio)).toBe(second.get(Radio));
      expect(first.get(Pair)).toBe(second.get(Pair));
      // What the parent binds is the parent's, whatever it needs.
      const session = new Session(new FixedClock());
      const given = new Container([bind(Session).toValue(session)]);
      expect(given.scope([bind(Clock).to(FixedClock)]).get(Visit)).toBe(given.scope([bind(Clock).to(FixedClock)]).get(Visit));
    });

    test("builds and keeps for itself a class that needs what the scope binds, itself or through a class that nobody binds, even as an optional parameter", () => {
      const parent = new Container();
      const first = parent.scope([bind(Clock).to(FixedClock)]);
      const second = parent.scope([bind(Clock).to(FixedClock)]);
      expect(first.get(Session)).toBe(first.get(Session));
      expect(first.get(Session)).not.toBe(second.get(Session));
      expect(first.get(Visit)).not.toBe(second.get(Visit));
      expect(first.get(Car).engine).toBe(parent.get(Engine));
      expect(first.get(Watch).clock).toBe(first.get(Clock));
      expect(parent.get(Watch).clock).toBeUndefined();
    });

    test("tells what is wrong as the container would: a token that nothing binds, a class without a token for its parameter, classes that need each other", () => {
      expect(() => new Container().scope([]).get(Car)).toThrow("Nothing is bound to Car → Clock");
      expect(() => new Container().scope([]).get(Gauge)).toThrow("Gauge needs a value for its parameter limit");
      expect(() => new Container([bind(Clock).to(FixedClock)]).scope([]).get(Greeter)).toThrow("Greeter needs a value for its parameter greeting");
      expect(() => new Container().scope([]).check(Chicken)).toThrow("Circular dependency: Chicken → Egg → Chicken");
    });

    test("releases what it built and what it created, the last first, never what its parent built; then builds them again for what needs them", async () => {
      released.length = 0;
      const parent = new Container([bind(Pool).to(Pool)]);
      const scope = parent.scope([bind(Clock).to(FixedClock)]);
      const visit = scope.create(Visit);
      scope.get(Server);
      await scope.dispose();
      expect(released).toEqual(["visit", "session"]);

      expect(scope.create(Visit).session).not.toBe(visit.session);
      await parent.dispose();
      expect(released).toEqual(["visit", "session", "server", "cache", "pool"]);
    });

    test("a plain child keeps for itself the classes that nobody binds, and releases none that it created", async () => {
      released.length = 0;
      const parent = new Container([bind(Clock).to(FixedClock)]);
      const child = parent.child([]);
      child.create(Visit);
      await child.dispose();
      expect(released).toEqual(["session"]);
    });
  });

  describe("releases what it built", () => {
    test("the last built first, with Symbol.asyncDispose or Symbol.dispose: a dependency outlives what needs it", async () => {
      released.length = 0;
      const container = new Container();
      container.get(Server);
      await container.dispose();
      expect(released).toEqual(["server", "cache", "pool"]);
    });

    test("what a factory made, but not a value that a binding gives: the value belongs to whoever made it", async () => {
      released.length = 0;
      const container = new Container([bind(Socket).toFactory(() => socket("made")), bind(Clock).toValue(socket("given") as unknown as Clock)]);
      container.get(Socket);
      container.get(Clock);
      await container.dispose();
      expect(released).toEqual(["made"]);
    });

    test("what a factory made that holds nothing, as null or a number, it lets go", async () => {
      const container = new Container([bind(Socket).toFactory(() => null as unknown as Socket), bind(Clock).toFactory(() => 3 as unknown as Clock)]);
      container.get(Socket);
      container.get(Clock);
      await expect(container.dispose()).resolves.toBeUndefined();
    });

    test("each instance once: what it released, it builds again if something needs it", async () => {
      released.length = 0;
      const container = new Container();
      const first = container.get(Pool);
      await container.dispose();
      await container.dispose();
      expect(released).toEqual(["pool"]);
      expect(container.get(Pool)).not.toBe(first);
    });

    test("a child releases what it built, never what its parent built", async () => {
      released.length = 0;
      const parent = new Container([bind(Pool).to(Pool)]);
      const child = parent.child([]);
      expect(child.get(Server).cache.pool).toBe(parent.get(Pool));
      await child.dispose();
      expect(released).toEqual(["server", "cache"]);
    });

    test("an instance that fails does not keep the others: the errors come together, after", async () => {
      released.length = 0;
      const container = new Container([bind(Socket).toFactory(() => broken("socket stuck")), bind(Clock).toFactory(() => broken("clock stuck") as unknown as Clock)]);
      container.get(Pool);
      container.get(Socket);
      container.get(Clock);
      const failure = await container.dispose().then(() => undefined, (error: unknown) => error);
      expect(released).toEqual(["pool"]);
      expect(failure).toBeInstanceOf(AggregateError);
      expect((failure as AggregateError).message).toBe("2 instances failed to release");
      expect((failure as AggregateError).errors.map(error => (error as Error).message)).toEqual(["clock stuck", "socket stuck"]);
    });

    test("one failure: its message says one", async () => {
      const container = new Container([bind(Socket).toFactory(() => broken("socket stuck"))]);
      container.get(Socket);
      await expect(container.dispose()).rejects.toThrow("1 instance failed to release");
    });
  });

  describe("says what is wrong", () => {
    test("a token that nothing is bound to, and the way to it", () => {
      expect(() => new Container().get(Clock)).toThrow("Nothing is bound to Clock");
      expect(() => new Container().get(Car)).toThrow("Nothing is bound to Car → Clock");
    });

    test("a parameter whose type has no token, and how to give its value", () => {
      expect(() => new Container([bind(Clock).to(FixedClock)]).get(Greeter)).toThrow("Greeter needs a value for its parameter greeting: give it with bind(Greeter).with({ greeting: … })");
      expect(() => new Container().get(Gauge)).toThrow("Gauge needs a value for its parameter limit: its type Limit has no token (export const Limit = new Token<Limit>()), or give it with bind(Gauge).with({ limit: … })");
      expect(new Container([bind(Gauge).with({ limit: 5 })]).get(Gauge).limit).toBe(5);
    });

    test("a parameter of the class bound to a port: its value goes after the binding of the port", () => {
      expect(() => new Container([bind(Shelf).to(FileShelf)]).get(Shelf)).toThrow("Shelf needs a value for its parameter fileName: give it with bind(Shelf).to(FileShelf).with({ fileName: … })");
      expect(new Container([bind(Shelf).to(FileShelf).with({ fileName: "shelf.json" })]).get(Shelf)).toEqual(new FileShelf("shelf.json"));
    });

    test("a type whose module declares no token, as a port without its token: the error names the type", () => {
      expect(() => new Container().get(Recorder)).toThrow("Recorder needs a value for its parameter binding: its type Binding has no token (export const Binding = new Token<Binding>()), or give it with bind(Recorder).with({ binding: … })");
    });

    test("a value for a parameter that the class does not have", () => {
      expect(() => new Container([bind(Engine).with({ power: 1 })]).get(Engine)).toThrow("Engine has no parameter named power");
      expect(() => new Container([bind(Clock).to(FixedClock), bind(Car).with({ engine: new Engine(), wheels: 4 })]).get(Car)).toThrow("Car has no parameter named wheels");
    });

    test("classes that need each other", () => {
      expect(() => new Container().get(Chicken)).toThrow("Circular dependency: Chicken → Egg → Chicken");
    });

    test("a class whose dependencies the build did not write", () => {
      expect(() => new Container().create(hidden())).toThrow("Hidden declares no dependencies: the build must run the dependencies plugin");
    });
  });
});
