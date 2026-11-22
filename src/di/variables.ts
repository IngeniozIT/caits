/** The start of the name of a variable that the frontend reads: the page sends it to the browser, and every visitor can read it. */
export const PUBLIC_PREFIX = "CAITS_PUBLIC_";

/** The name, on the $global of a page, of the variables that its frontend reads: Marko sends them to the browser with the page. */
export const PAGE_VARIABLES = "caitsVariables";

/** Whether the frontend reads a variable: ENVIRONMENT, which `inEnvironment` compares, or a variable whose name starts with CAITS_PUBLIC_. */
export const isPublic = (name: string): boolean => name === "ENVIRONMENT" || name.startsWith(PUBLIC_PREFIX);

/** The variables of an environment that the frontend reads. The others stay in the backend. */
export function publicVariablesOf(variables: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(Object.entries(variables).flatMap(([name, value]) => isPublic(name) && value !== undefined ? [[name, value]] : []));
}

type Context = { serializedGlobals: Record<string, boolean> };

/**
 * The createContext of the router of @marko/run, whose context also holds the variables of the process that the frontend reads: a page
 * sends them to the browser, as its $global, so its frontend reads them in the browser as on the server.
 */
export function withPageVariables<A extends unknown[], C extends Context>(createContext: (...args: A) => C): (...args: A) => C {
  return (...args) => {
    const context = createContext(...args);
    Object.assign(context, { [PAGE_VARIABLES]: publicVariablesOf(process.env) });
    context.serializedGlobals[PAGE_VARIABLES] = true;
    return context;
  };
}
