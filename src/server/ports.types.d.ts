/** The types of ports.js, for the projects: TypeScript reads no types from the JavaScript of a package. Keep them the same as ports.js. */

/** The ports of an app, with their defaults: that of its server, and that of HMR in `caits dev`. */
export declare const PORTS: Readonly<{ PORT: 3000; HMR_PORT: 24678 }>;

export type PortName = keyof typeof PORTS;

/** The names of the ports of an app. */
export declare const PORT_NAMES: readonly PortName[];

/** The variables of the .env file of a project: none without the file. */
export declare function envFileOf(folder: string): Record<string, string | undefined>;

/**
 * Gives the environment the ports that the .env file of a project sets, and that the environment does not set itself: only those that
 * the command asks for, all by default. A port that is not a whole number from 1 to 65535, from 0 for PORT, is an error.
 */
export declare function loadPorts(folder: string, names?: readonly PortName[], environment?: Record<string, string | undefined>): void;

/** The port of a variable: that of the environment, else its default. */
export declare function portOf(name: PortName, environment?: Record<string, string | undefined>): number;
