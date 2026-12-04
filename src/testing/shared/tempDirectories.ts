import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

/** Folders in the temporary folder of the system: `make` gives a new empty one at each call, and `removeAll` removes them all. */
export function tempDirectories() {
  const directories = new Set<string>();
  return {
    make: async (): Promise<string> => {
      const directory = await mkdtemp(join(tmpdir(), "contract-"));
      directories.add(directory);
      return directory;
    },
    removeAll: async (): Promise<void> => { await Promise.all([...directories].map(directory => rm(directory, { recursive: true, force: true }))); }
  };
}

/** Gives a new empty folder at each call, and removes them all after the tests of the file. */
export function useTempDirectories() {
  const { make, removeAll } = tempDirectories();
  afterAll(removeAll);
  return make;
}
