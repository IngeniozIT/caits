import { Token } from "../Token.js";

/** What the build writes next to each class: the parameters of its constructor, in order. */
export const DEPENDENCIES = Symbol.for("kernel.dependencies");

/**
 * A parameter of a constructor: its name, and the token of its type when the type has one (a port and its token, or a class). The name
 * of the type goes with its token: if the module of the type declares no token, the error names the type.
 */
export type Dependency = { readonly name: string; readonly type?: string; readonly token?: () => unknown; readonly optional?: true };

export type Concrete<T = unknown> = new (...args: never[]) => T;
export type Key<T = unknown> = Token<T> | (abstract new (...args: never[]) => T);

/** What the di.ts of a context exports: the function that defines the entries of the context. */
export type Definition = (container: Container) => void;

/** How the container gets what a key stands for: a value, another key, or a function that makes the value, once or at each get. */
type Entry =
  | { readonly value: unknown }
  | { readonly alias: Key }
  | { readonly make: (container: Container) => unknown; readonly kept: boolean };

const describe = (route: readonly Key[]) => route.map(key => key.name).join(" → ");

export const isKey = (value: unknown): value is Key => value instanceof Token || typeof value === "function";

export const dependenciesOf = (type: Concrete): readonly Dependency[] | undefined =>
  (type as unknown as { [DEPENDENCIES]?: readonly Dependency[] })[DEPENDENCIES];

/** Releases an instance that holds a resource: with Symbol.asyncDispose, else Symbol.dispose. Another instance holds none. */
async function release(instance: unknown): Promise<void> {
  const { [Symbol.asyncDispose]: asyncDispose, [Symbol.dispose]: dispose } = Object(instance) as Partial<AsyncDisposable & Disposable>;
  if (typeof asyncDispose === "function") await asyncDispose.call(instance);
  else if (typeof dispose === "function") dispose.call(instance);
}

/**
 * Gives what each key stands for. A di.ts defines the entries: a value (`setValue`), another key (`setAlias`), a function that makes
 * the value once (`setLazy`) or at each get (`setDynamic`). The function gets the container: it reads other entries, and the variables
 * of the environment (`env`). A class without an entry is built with its dependencies, once. In a file, an entry replaces the entry of
 * the same key written before it; `inEnvironment` writes the entries of one environment.
 */
export class Container {
  private readonly entries = new Map<Key, Entry>();
  /** The di.ts that defined each key. */
  private readonly files = new Map<Key, string>();
  /** The di.ts that runs. */
  private file: string | undefined;
  private readonly built = new Map<Key, unknown>();
  /** What it made, in order. Its release goes the other way. */
  private readonly made = new Set<unknown>();
  /** The keys that something asked for: what the container built holds what they gave. */
  private readonly used = new Set<Key>();
  /** The keys that it resolves now, in order: a key that comes twice is a cycle. */
  private readonly resolving: Key[] = [];

  constructor(private readonly variables: Readonly<Record<string, string | undefined>> = {}) {}

  /** This value stands for the key. */
  setValue<T>(key: Key<T>, value: NoInfer<T>): void {
    this.set(key, { value });
  }

  /** The other key stands for the key: its entry, or the class itself, which the container builds. */
  setAlias<T>(key: Key<T>, other: Key<NoInfer<T>>): void {
    this.set(key, { alias: other });
  }

  /** The function makes the value the first time that something needs it. The container keeps the value. */
  setLazy<T>(key: Key<T>, make: (container: Container) => NoInfer<T>): void {
    this.set(key, { make, kept: true });
  }

  /** The function makes a value each time that something needs it. */
  setDynamic<T>(key: Key<T>, make: (container: Container) => NoInfer<T>): void {
    this.set(key, { make, kept: false });
  }

  /** Runs the function only in the environment of this name, the one that the variable ENVIRONMENT gives. */
  inEnvironment(name: string, define: Definition): void {
    if (this.variables.ENVIRONMENT === name) define(this);
  }

  /** The value of a variable of the environment. A variable that is absent or empty is an error. */
  env(name: string): string {
    const value = this.optionalEnv(name);
    if (value === undefined) throw new Error(`The variable ${name} is not set: give it in the file of variables of the environment, or in the environment itself`);
    return value;
  }

  /** The value of a variable of the environment, or undefined when it is absent or empty: for a setting that the app can do without. */
  optionalEnv(name: string): string | undefined {
    return this.variables[name] || undefined;
  }

  /** What the key stands for. */
  get<T>(key: Key<T>): T {
    return this.resolve(key) as T;
  }

  /**
   * Runs the function of a di.ts, and remembers the file of each key that it defines. A key that another di.ts defined is refused:
   * one value would win for the whole app, without a word.
   */
  load(file: string, define: Definition): void {
    this.file = file;
    try {
      define(this);
    } finally {
      this.file = undefined;
    }
  }

  /**
   * From now on, this value stands for the key: a test gives its own fake. A key that something asked for already is refused: what the
   * container built would keep the former value.
   */
  replace<T, Given extends T>(key: Key<T>, value: Given): Given {
    if (this.used.has(key)) throw new Error(`${key.name} is used already, and what the container built keeps it. Replace a dependency at the start of the test, before the app uses it; or keep the fake that the test gave, and change it.`);
    this.entries.set(key, { value });
    return value;
  }

  /**
   * Releases what this container built, the last built first, so a dependency outlives what needs it: each instance with
   * Symbol.asyncDispose or Symbol.dispose. A value that setValue gives, and what a setDynamic function makes, belong to whoever made them.
   * Every instance is released, even when another fails: the errors come together, after. What it released, it builds again if
   * something needs it.
   */
  async dispose(): Promise<void> {
    const instances = [...this.made].reverse();
    this.made.clear();
    this.built.clear();
    const errors: unknown[] = [];
    for (const instance of instances) {
      try {
        await release(instance);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, `${errors.length} instance${errors.length === 1 ? "" : "s"} failed to release`);
  }

  private set(key: Key, entry: Entry): void {
    if (this.file !== undefined) {
      const other = this.files.get(key);
      if (other !== undefined && other !== this.file) throw new Error(`${key.name} is defined by ${other} and by ${this.file}: one di.ts defines a key. Keep its entry in one of them: in the di.ts of shared for a key that the contexts share.`);
      this.files.set(key, this.file);
    }
    this.entries.set(key, entry);
  }

  private resolve(key: Key): unknown {
    this.used.add(key);
    const entry = this.entries.get(key);
    if (entry && "value" in entry) return entry.value;
    if (this.built.has(key)) return this.built.get(key);
    const route = [...this.resolving, key];
    if (this.resolving.includes(key)) throw new Error(`Circular dependency: ${describe(route)}`);
    if (!entry && key instanceof Token) throw new Error(`Nothing defines ${describe(route)}: define it in the di.ts of its context, with container.setAlias, setLazy, setDynamic or setValue`);
    this.resolving.push(key);
    try {
      if (entry && "alias" in entry) return this.resolve(entry.alias);
      const instance = entry ? entry.make(this) : this.build(key as Concrete);
      if (!entry || entry.kept) {
        this.built.set(key, instance);
        this.made.add(instance);
      }
      return instance;
    } finally {
      this.resolving.pop();
    }
  }

  private build(type: Concrete): unknown {
    const dependencies = dependenciesOf(type);
    if (!dependencies && type.length > 0) throw new Error(`${type.name} declares no dependencies: the build must run the dependencies plugin`);
    const args = (dependencies ?? []).map(({ name, type: typeName, token, optional }) => {
      const key = token?.();
      // An optional parameter keeps its default value when its type has no token, or when nothing defines its token.
      if (optional && (!isKey(key) || (key instanceof Token && !this.entries.has(key)))) return undefined;
      if (isKey(key)) return this.resolve(key);
      const noToken = typeName ? `its type ${typeName} has no token (export const ${typeName} = new Token<${typeName}>()), or ` : "";
      throw new Error(`${describe(this.resolving)} needs a value for its parameter ${name}: ${noToken}build the class in a di.ts, with container.setLazy(${type.name}, c => new ${type.name}(…))`);
    });
    return new type(...(args as never[]));
  }
}
