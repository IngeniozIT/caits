/** The types of ports.js, for the projects: TypeScript reads no types from the JavaScript of a package. Keep them the same as ports.js. */

/** The ports of an app, with their defaults: that of its server, and that of HMR in `caits dev`. */
export declare const PORTS: Readonly<{ PORT: 3000; HMR_PORT: 24678 }>;

/** The address where the servers of an app listen: every IPv4 address. */
export declare const ADDRESS: "0.0.0.0";

export type PortName = keyof typeof PORTS;

/** The variables that the commands read in the file of variables of a project. */
export type Variable = PortName | "MUTATION_CONCURRENCY" | "ENVIRONMENT";

/** The file of variables of a command that gives none with --env: .env, in the folder where it runs. */
export declare const ENV_FILE: ".env";

/** The variables of a file of variables: none without the file. */
export declare function envFileOf(file: string): Record<string, string | undefined>;

/**
 * The file of variables that the arguments of a command give with --env, else .env; and the other arguments. The file that --env gives
 * must be there, and --env comes once.
 */
export declare function envFileIn(args: readonly string[]): { file: string; rest: string[] };

/** The variables that a file of variables sets, and that the environment does not set itself: an empty one counts as none. */
export declare function fileVariables(file: string, environment?: Record<string, string | undefined>): Record<string, string | undefined>;

/**
 * Gives the environment the variables that a file of variables sets, and that the environment does not set itself. It checks those that
 * the command reads: a value that breaks the rule of its variable is an error.
 */
export declare function loadVariables(file: string, names: readonly Variable[], environment?: Record<string, string | undefined>): void;

/** The port of a variable: that of the environment, else its default. */
export declare function portOf(name: PortName, environment?: Record<string, string | undefined>): number;
