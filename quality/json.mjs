import { readFileSync } from "node:fs";

/** @type {(file: URL | string) => unknown} */
export const readJson = file => JSON.parse(readFileSync(file, "utf8"));
