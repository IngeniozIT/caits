import { describe, expect, test } from "vitest";
import { Token } from "../Token.js";
import { Container, type Definition } from "./Container.js";

interface Clock { now(): string }
const Clock = new Token<Clock>();
class FixedClock implements Clock {
  now(): string { return "noon"; }
}
const midnight: Clock = { now: () => "midnight" };
class Engine {}
class Car {
  constructor(readonly engine: Engine, readonly clock: Clock) {}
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
class Greeter {
  constructor(readonly greeting: string, readonly clock: Clock) {}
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
  constructor(readonly definition: Definition) {}
}
const Dawn = new Token<Clock>();
const Dusk = new Token<Clock>();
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
type Socket = { readonly [Symbol.asyncDispose]: () => Promise<void> };
const Socket = new Token<Socket>();
const socket = (name: string): Socket => ({ [Symbol.asyncDispose]: async () => { released.push(name); } });
const broken = (message: string) => ({ [Symbol.asyncDispose]: async () => { throw new Error(message); } });

describe("a container", () => {
  describe("gives what an entry says", () => {
    test("a value", () => {
      const container = new Container();
      container.setValue(Clock, midnight);
      expect(container.get(Clock)).toBe(midnight);
    });

    test("another entry, by its key", () => {
      const container = new Container();
      container.setValue(Dawn, midnight);
      container.setAlias(Clock, Dawn);
      expect(container.get(Clock)).toBe(midnight);
    });

    test("a class that it builds, once: the key and the class give the same instance", () => {
      const container = new Container();
      container.setAlias(Clock, FixedClock);
      expect(container.get(Clock).now()).toBe("noon");
      expect(container.get(Clock)).toBe(container.get(FixedClock));
    });

    test("only what is of the type of the key: the type check refuses another value, class or function", () => {
      const container = new Container();
      // @ts-expect-error: an empty object is not a Clock
      container.setValue(Clock, {});
      // @ts-expect-error: an Engine is not a Clock
      container.setAlias(Clock, Engine);
      // @ts-expect-error: an Engine is not a Clock
      container.setLazy(Clock, () => new Engine());
      // @ts-expect-error: an Engine is not a Clock
      container.setDynamic(Clock, () => new Engine());
      expect(container.get(Clock)).toBeInstanceOf(Engine);
    });

    test("a function runs only when something needs its value", () => {
      const container = new Container();
      const given: Container[] = [];
      container.setLazy(Car, each => { given.push(each); return new Car(each.get(Engine), midnight); });

      expect(given).toEqual([]);
    });

    test("what the function makes the first time, with the container, is kept", () => {
      const container = new Container();
      const given: Container[] = [];
      container.setLazy(Car, each => { given.push(each); return new Car(each.get(Engine), midnight); });

      const car = container.get(Car);

      expect(container.get(Car)).toBe(car);
      expect(given).toHaveLength(1);
      expect(given[0]).toBe(container);
      expect(car.engine).toBe(container.get(Engine));
    });

    test("what a function makes each time that something needs it, with the container", () => {
      const container = new Container();
      container.setDynamic(Car, given => new Car(given.get(Engine), midnight));

      const car = container.get(Car);

      expect(container.get(Car)).not.toBe(car);
      expect(car.engine).toBe(container.get(Engine));
    });

    test("the last entry of a key replaces the one before it, whatever they are", () => {
      const container = new Container();
      container.setValue(Clock, midnight);
      container.setAlias(Clock, FixedClock);
      expect(container.get(Clock).now()).toBe("noon");

      const other = new Container();
      other.setLazy(Clock, () => new FixedClock());
      other.setDynamic(Clock, () => midnight);
      other.setValue(Clock, { now: () => "dusk" });
      expect(other.get(Clock).now()).toBe("dusk");
    });
  });

  describe("builds a class that no entry gives", () => {
    test("with its dependencies, and with the dependencies of these: one instance for each key", () => {
      const container = new Container();
      container.setAlias(Clock, FixedClock);
      const car = container.get(Car);
      expect(car.engine).toBeInstanceOf(Engine);
      expect(car.clock.now()).toBe("noon");
      expect(container.get(Car)).toBe(car);
      expect(container.get(Garage).car).toBe(car);
      expect(container.get(Engine)).toBe(car.engine);
    });

    test("a class without a constructor of its own is built with the dependencies of its parent", () => {
      const container = new Container();
      container.setAlias(Clock, FixedClock);
      expect(container.get(Truck).engine).toBeInstanceOf(Engine);
    });

    test("an optional parameter keeps its default value when its type has no token, or when nothing defines its token", () => {
      const container = new Container();
      expect(container.get(Radio).clock.now()).toBe("default");
      expect(container.get(Radio).station).toBeUndefined();
      const withClock = new Container();
      withClock.setAlias(Clock, FixedClock);
      expect(withClock.get(Garage).opening).toBe("9:00");
    });

    test("an optional parameter takes the entry of its token when something defines it", () => {
      const container = new Container();
      container.setAlias(Clock, FixedClock);
      expect(container.get(Radio).clock.now()).toBe("noon");
    });
  });

  describe("in an environment", () => {
    test("runs the entries of the environment that ENVIRONMENT names, with the container: they replace those written before", () => {
      const container = new Container({ ENVIRONMENT: "test" });
      container.setAlias(Clock, FixedClock);
      container.inEnvironment("test", given => { given.setValue(Clock, midnight); });
      expect(container.get(Clock)).toBe(midnight);
    });

    test("leaves the entries of another environment, and all of them without ENVIRONMENT", () => {
      const ran: Container[] = [];
      const define = (given: Container) => { ran.push(given); };
      new Container({ ENVIRONMENT: "prod" }).inEnvironment("test", define);
      new Container().inEnvironment("test", define);
      expect(ran).toEqual([]);
    });

    test("gives the value of a variable of the environment", () => {
      expect(new Container({ DATA_DIRECTORY: ".data/dev" }).env("DATA_DIRECTORY")).toBe(".data/dev");
    });

    test("refuses a variable that is absent or empty, by its name", () => {
      const refusal = "The variable DATA_DIRECTORY is not set: give it in the file of variables of the environment, or in the environment itself";
      expect(() => new Container().env("DATA_DIRECTORY")).toThrow(refusal);
      expect(() => new Container({ DATA_DIRECTORY: "" }).env("DATA_DIRECTORY")).toThrow(refusal);
    });

    test("gives a variable that the app can do without, or undefined when it is absent or empty", () => {
      const container = new Container({ UMAMI_WEBSITE_ID: "a1b2", UMAMI_DOMAINS: "" });
      expect(["UMAMI_WEBSITE_ID", "UMAMI_DOMAINS", "UMAMI_SCRIPT_URL"].map(name => container.optionalEnv(name))).toEqual(["a1b2", undefined, undefined]);
    });

    test("a function reads a variable only when something needs its value", () => {
      const container = new Container({ ENVIRONMENT: "test" });
      container.setLazy(Shelf, given => new FileShelf(given.env("SHELF_FILE")));
      container.inEnvironment("test", given => { given.setValue(Shelf, { put: () => {} }); });
      expect(() => container.get(Shelf)).not.toThrow();
    });
  });

  describe("runs the di.ts of each context", () => {
    test("with the container", () => {
      const container = new Container();
      container.load("src/backend/time/di.ts", given => { given.setValue(Clock, midnight); });
      expect(container.get(Clock)).toBe(midnight);
    });

    test("refuses a key that two di.ts define, and names the key and both files", () => {
      const container = new Container({ ENVIRONMENT: "test" });
      container.load("src/backend/time/di.ts", given => { given.setAlias(Clock, FixedClock); });
      const refusal = "Clock is defined by src/backend/time/di.ts and by src/backend/shop/di.ts: one di.ts defines a key. Keep its entry in one of them: in the di.ts of shared for a key that the contexts share.";
      expect(() => { container.load("src/backend/shop/di.ts", given => { given.setValue(Clock, midnight); }); }).toThrow(refusal);
      expect(() => { container.load("src/backend/shop/di.ts", given => { given.inEnvironment("test", inside => { inside.setLazy(Clock, () => midnight); }); }); }).toThrow(refusal);
      expect(container.get(Clock).now()).toBe("noon");
    });

    test("a di.ts replaces its own entries: below in the file, or in an environment", () => {
      const container = new Container({ ENVIRONMENT: "test" });
      container.load("src/backend/time/di.ts", given => {
        given.setAlias(Clock, FixedClock);
        given.setValue(Clock, { now: () => "dusk" });
        given.inEnvironment("test", inside => { inside.setValue(Clock, midnight); });
      });
      expect(container.get(Clock)).toBe(midnight);
    });

    test("an entry written out of a di.ts belongs to no file: a di.ts replaces it", () => {
      const container = new Container();
      container.setAlias(Clock, FixedClock);
      container.load("src/backend/shared/di.ts", given => { given.setValue(Clock, midnight); });
      expect(container.get(Clock)).toBe(midnight);
    });

    test("a di.ts keeps no entry written after it", () => {
      const container = new Container();
      container.load("src/backend/time/di.ts", () => {});
      container.setAlias(Clock, FixedClock);
      expect(() => { container.load("src/backend/shop/di.ts", given => { given.setValue(Clock, midnight); }); }).not.toThrow();
    });

    test("a di.ts that fails keeps no entry written after it", () => {
      const container = new Container();
      expect(() => { container.load("src/backend/time/di.ts", () => { throw new Error("broken di.ts"); }); }).toThrow("broken di.ts");
      container.setAlias(Clock, FixedClock);
      expect(() => { container.load("src/backend/shop/di.ts", given => { given.setValue(Clock, midnight); }); }).not.toThrow();
    });
  });

  describe("replaces a dependency for a test", () => {
    test("gives back the dependency that it was given", () => {
      expect(new Container().replace(Clock, midnight)).toBe(midnight);
    });

    test("gives the dependency from now on, in place of the entry of a di.ts", () => {
      const container = new Container();
      container.load("src/backend/time/di.ts", given => { given.setAlias(Clock, FixedClock); });
      container.replace(Clock, midnight);
      expect(container.get(Car).clock).toBe(midnight);
    });

    test.for([
      ["the test asked for", (container: Container) => { container.get(Clock); }],
      ["another key stands for", (container: Container) => { container.get(Dawn); }],
      ["a class needs", (container: Container) => { container.get(Car); }],
      ["a function read", (container: Container) => { container.get(Dusk); }]
    ] as const)("refuses a key that %s already: what the container built keeps the former dependency", ([, use]) => {
      const container = new Container();
      container.setValue(Clock, new FixedClock());
      container.setAlias(Dawn, Clock);
      container.setLazy(Dusk, given => given.get(Clock));
      use(container);
      expect(() => container.replace(Clock, midnight)).toThrow("Clock is used already, and what the container built keeps it. Replace a dependency at the start of the test, before the app uses it; or keep the fake that the test gave, and change it.");
      expect(container.get(Clock).now()).toBe("noon");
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

    test("what a function made once, but neither a value nor what a function makes each time: they belong to whoever made them", async () => {
      released.length = 0;
      const container = new Container();
      container.setLazy(Socket, () => socket("made once"));
      container.setValue(Dawn, socket("given") as unknown as Clock);
      container.setDynamic(Dusk, () => socket("made each time") as unknown as Clock);
      container.get(Socket);
      container.get(Dawn);
      container.get(Dusk);
      await container.dispose();
      expect(released).toEqual(["made once"]);
    });

    test("what a function made that holds nothing, as null or a number, it lets go", async () => {
      const container = new Container();
      container.setLazy(Socket, () => null as unknown as Socket);
      container.setLazy(Clock, () => 3 as unknown as Clock);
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

    test("an instance that fails does not keep the others from their release", async () => {
      released.length = 0;
      const container = new Container();
      container.setLazy(Socket, () => broken("socket stuck"));
      container.get(Pool);
      container.get(Socket);
      await container.dispose().catch(() => undefined);
      expect(released).toEqual(["pool"]);
    });

    test("the errors of the instances that fail come together, after the release", async () => {
      const container = new Container();
      container.setLazy(Socket, () => broken("socket stuck"));
      container.setLazy(Clock, () => broken("clock stuck") as unknown as Clock);
      container.get(Socket);
      container.get(Clock);
      const failure = await container.dispose().then(() => undefined, (error: unknown) => error);
      expect(failure).toBeInstanceOf(AggregateError);
      expect((failure as AggregateError).message).toBe("2 instances failed to release");
      expect((failure as AggregateError).errors.map(error => (error as Error).message)).toEqual(["clock stuck", "socket stuck"]);
    });

    test("one failure: its message says one", async () => {
      const container = new Container();
      container.setLazy(Socket, () => broken("socket stuck"));
      container.get(Socket);
      await expect(container.dispose()).rejects.toThrow("1 instance failed to release");
    });
  });

  describe("says what is wrong", () => {
    test("a token that nothing defines, and the way to it", () => {
      const how = "define it in the di.ts of its context, with container.setAlias, setLazy, setDynamic or setValue";
      expect(() => new Container().get(Clock)).toThrow(`Nothing defines Clock: ${how}`);
      expect(() => new Container().get(Car)).toThrow(`Nothing defines Car → Clock: ${how}`);
      const container = new Container();
      container.setAlias(Dawn, Clock);
      expect(() => container.get(Dawn)).toThrow(`Nothing defines Dawn → Clock: ${how}`);
    });

    test("a parameter of a type without a name of its own, as a text: the way to build the class", () => {
      const container = new Container();
      container.setAlias(Clock, FixedClock);
      expect(() => container.get(Greeter)).toThrow("Greeter needs a value for its parameter greeting: build the class in a di.ts, with container.setLazy(Greeter, c => new Greeter(…))");
    });

    test("a parameter whose type has a name but no token: how to declare its token, or to build the class", () => {
      expect(() => new Container().get(Gauge)).toThrow("Gauge needs a value for its parameter limit: its type Limit has no token (export const Limit = new Token<Limit>()), or build the class in a di.ts, with container.setLazy(Gauge, c => new Gauge(…))");
    });

    test("a parameter of the class that stands for a port: the way to the class", () => {
      const container = new Container();
      container.setAlias(Shelf, FileShelf);
      expect(() => container.get(Shelf)).toThrow("Shelf → FileShelf needs a value for its parameter fileName: build the class in a di.ts, with container.setLazy(FileShelf, c => new FileShelf(…))");
    });

    test("a type whose module declares no token, as a port without its token: the error names the type", () => {
      expect(() => new Container().get(Recorder)).toThrow("Recorder needs a value for its parameter definition: its type Definition has no token (export const Definition = new Token<Definition>()), or build the class");
    });

    test("classes that need each other, entries that read each other, a key that stands for itself", () => {
      expect(() => new Container().get(Chicken)).toThrow("Circular dependency: Chicken → Egg → Chicken");
      const container = new Container();
      container.setLazy(Dawn, given => given.get(Dusk));
      container.setDynamic(Dusk, given => given.get(Dawn));
      container.setAlias(Clock, Clock);
      expect(() => container.get(Dawn)).toThrow("Circular dependency: Dawn → Dusk → Dawn");
      expect(() => container.get(Clock)).toThrow("Circular dependency: Clock → Clock");
    });

    test("a class whose dependencies the build did not write", () => {
      expect(() => new Container().get(hidden())).toThrow("Hidden declares no dependencies: the build must run the dependencies plugin");
    });

    test("after an error, the way to the next key starts again", () => {
      const container = new Container();
      expect(() => container.get(Chicken)).toThrow("Circular dependency");
      expect(() => container.get(Clock)).toThrow("Nothing defines Clock: define it");
    });
  });
});
