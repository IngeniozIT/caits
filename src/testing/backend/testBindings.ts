/// <reference path="../../virtual-modules.d.ts" />
import { bindings } from "virtual:kernel/backend-test";
import type { Binding } from "../../di/Container.js";

/** The test.di.ts of each context, and of shared, by the name of its context: the bindings that replace, in tests, those that reach outside the process. */
export const testBindings: Record<string, readonly Binding[]> = Object.fromEntries(
  Object.entries(bindings).map(([path, list]) => [/backend\/([^/]+)\//.exec(path)![1], list])
);
