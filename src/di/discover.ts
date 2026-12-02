import type { Translation } from "../messaging/ContextMap.js";
import type { Answer } from "../messaging/ErrorResponses.js";
import type { Definition } from "./Container.js";

export type Class = abstract new (...args: never[]) => unknown;
export type UseCase = { readonly input: Class; readonly handler: Class };
/**
 * A context of the backend: its use cases, its controllers, its context map (the events of shared that it hears, and the events of its
 * own that it shares or reacts to), and the lines of its error responses, which its controllers answer with.
 */
export type ContextModules = { useCases: UseCase[]; controllers: Class[]; map: Translation[]; answers: readonly Answer[] };
/** The di.ts of each context of a side, with its file, that of shared first. */
export type Definitions = readonly (readonly [file: string, define: Definition])[];
/** The backend: the di.ts of each context, and the contexts by their name. */
export type BackendModules = { definitions: Definitions; contexts: Record<string, ContextModules> };

type Modules = Record<string, Record<string, unknown>>;

const SHARED = "shared";

const contextOf = (path: string) => /backend\/([^/]+)\//.exec(path)![1];
export const classesOf = (module: Record<string, unknown>) => Object.values(module).filter((value): value is Class => typeof value === "function");

export function single<T>(found: T[], what: string): T {
  if (found.length !== 1) throw new Error(`${what} (found ${found.length})`);
  return found[0];
}

/** Where the plugin of the kernel writes the input DTO of a handler (see declareDependencies.js). */
export const INPUT = Symbol.for("kernel.input");

/**
 * The use case of a handler: the handler, and the input DTO that its execute takes. The plugin of the kernel reads the class from the
 * type of the parameter, as it reads the ports from the types of the constructor.
 */
export function useCaseOf(path: string, module: Record<string, unknown>): UseCase {
  const handler = single(classesOf(module), `${path} declares one handler`);
  const input = (handler as { [INPUT]?: () => unknown })[INPUT]?.();
  if (typeof input !== "function") {
    throw new Error(`${path}: ${handler.name}.execute names no input DTO. Give its parameter the type of the input DTO, the class that the use case receives.`);
  }
  return { input: input as Class, handler };
}

/**
 * The lines of a file of a context, as it gives them, a context map or error responses: the kernel refuses, when it starts, an export
 * that is not a list of lines, rather than lose what it holds without a word. `isLine` tells a line, and `lists` what the file lists.
 */
export function linesIn<L>(path: string, lines: unknown, isLine: (line: Partial<Record<string, unknown>>) => boolean, lists: string): L[] {
  const refused = (what: string) => new Error(`${path} lists ${lists}: ${what}`);
  if (!Array.isArray(lines)) throw refused(`${JSON.stringify(lines) ?? typeof lines} is not a list`);
  for (const line of lines as unknown[]) {
    if (!isLine(line ?? {})) throw refused(`${JSON.stringify(line) ?? typeof line} is not a line`);
  }
  return lines as L[];
}

/** A line of a backend context map: one that hears or reacts gives inputs, one that shares gives events. */
const isTranslation = ({ kind, event, inputs, events }: Partial<Record<string, unknown>>) =>
  typeof event === "function" && (kind === "shares" ? typeof events === "function" : (kind === "hears" || kind === "reacts") && typeof inputs === "function");

/** A line of the error responses of a context: an error class, and the function that gives the response. */
const isAnswer = ({ error, response }: Partial<Record<string, unknown>>) => typeof error === "function" && typeof response === "function";

/**
 * The lines of the error responses of a context, as its presentation/error-responses.ts gives them. The kernel refuses, when it starts,
 * a file that answers an error class twice: its first line answers, and the second never would.
 */
function answersIn(path: string, exported: unknown): Answer[] {
  const answers = linesIn<Answer>(path, exported, isAnswer, "the lines of its error responses, export default [answer(SomeError, error => problem(…))], made with @ingenioz-it/caits/messaging/ErrorResponses");
  const twice = answers.find(({ error }, index) => answers.findIndex(line => line.error === error) < index);
  if (twice) throw new Error(`${path} answers ${twice.error.name} twice, but a context answers an error class once: its first line answers, and the second never would. Keep one line for ${twice.error.name}.`);
  return answers;
}

/** The function that a di.ts exports: the kernel refuses another export when it starts, rather than lose what it holds without a word. */
function definitionIn(path: string, exported: unknown): Definition {
  if (typeof exported !== "function") throw new Error(`${path} exports the function that defines the entries of its context, export default (container: Container) => { … }: ${JSON.stringify(exported) ?? typeof exported} is not one`);
  return exported as Definition;
}

/** The di.ts of the contexts of a side, each with its file: that of shared first, so a context reads the entries of shared. */
export function definitionsOf(found: Record<string, unknown>, contextOf: (path: string) => string): Definitions {
  const definitions = Object.entries(found).map(([path, exported]) => [path, definitionIn(path, exported)] as const);
  return [...definitions.filter(([path]) => contextOf(path) === SHARED), ...definitions.filter(([path]) => contextOf(path) !== SHARED)];
}

/**
 * Turns the modules found in the backend folder (src/backend by default) into the backend: the di.ts of each context defines its entries
 * in the container of the backend, that of shared first; a handler serves the input DTO that its execute takes; the context map of a
 * context gives the events of shared that it hears, and those of its own that it shares or reacts to; and the error responses of a
 * context give the lines that its controllers answer with.
 */
export function discover(found: {
  definitions: Record<string, unknown>;
  handlers: Modules;
  controllers: Modules;
  maps: Record<string, Translation[]>;
  errorResponses: Record<string, unknown>;
}): BackendModules {
  const contexts: Record<string, ContextModules> = {};
  const context = (path: string) => contexts[contextOf(path)] ??= { useCases: [], controllers: [], map: [], answers: [] };

  for (const [path, module] of Object.entries(found.handlers)) context(path).useCases.push(useCaseOf(path, module));
  for (const [path, module] of Object.entries(found.controllers)) context(path).controllers.push(...classesOf(module));
  for (const [path, map] of Object.entries(found.maps)) {
    if (contextOf(path) === SHARED) throw new Error(`the backend context shared hears no other context: it has no context map (${path})`);
    context(path).map = linesIn(path, map, isTranslation, "the lines of its context map, export default [when(…), share(…)], made with @ingenioz-it/caits/messaging/ContextMap");
  }
  for (const [path, exported] of Object.entries(found.errorResponses)) context(path).answers = answersIn(path, exported);

  return { definitions: definitionsOf(found.definitions, contextOf), contexts };
}
