import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { loadPorts, PORT_NAMES, PORTS, portOf } from "./ports.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/** The folder of a project, with its .env file when it has one. */
function project(env?: string): string {
  const folder = mkdtempSync(join(tmpdir(), "caits-ports-"));
  folders.push(folder);
  if (env !== undefined) writeFileSync(join(folder, ".env"), env);
  return folder;
}

describe("loadPorts", () => {
  test("gives the environment the ports of the .env file of the project, and none of its other variables", () => {
    const environment: Record<string, string | undefined> = {};
    loadPorts(project("# The ports of this computer\nPORT=3177\nHMR_PORT=\"24777\"\nE2E_PORT=4311\nDATA_DIR=/data\n"), PORT_NAMES, environment);

    expect(environment).toEqual({ PORT: "3177", HMR_PORT: "24777" });
  });

  test("a variable of the environment wins over the file; an empty one, in the environment or in the file, counts as none", () => {
    const environment: Record<string, string | undefined> = { PORT: "8080", HMR_PORT: "" };
    loadPorts(project("PORT=\nHMR_PORT=24777\n"), PORT_NAMES, environment);
    const empty: Record<string, string | undefined> = {};
    loadPorts(project("PORT=\n"), PORT_NAMES, empty);

    expect([environment, empty]).toEqual([{ PORT: "8080", HMR_PORT: "24777" }, {}]);
  });

  test("without a .env file, leaves the environment as it is", () => {
    const environment: Record<string, string | undefined> = { HMR_PORT: "24777" };
    loadPorts(project(), PORT_NAMES, environment);

    expect(environment).toEqual({ HMR_PORT: "24777" });
  });

  test.for([["65536"], ["80a"], ["a80"], ["-80"], ["8.5"]])("a port %s is an error, which names the variable and where it is", ([port]) => {
    expect(() => { loadPorts(project(`HMR_PORT=${port}\n`), PORT_NAMES, {}); }).toThrow(`HMR_PORT is "${port}" in .env: a port is a whole number from 1 to 65535.`);
    expect(() => { loadPorts(project(), PORT_NAMES, { PORT: port }); }).toThrow(`PORT is "${port}" in the environment: a port is a whole number from 0 to 65535, 0 for any free port.`);
  });

  test("a port is a whole number from 1 to 65535; PORT may be 0, for any free port, as the server takes it", () => {
    const environment: Record<string, string | undefined> = { PORT: "0" };
    loadPorts(project("HMR_PORT=65535\n"), PORT_NAMES, environment);
    const lowest: Record<string, string | undefined> = { HMR_PORT: "1" };
    loadPorts(project(), PORT_NAMES, lowest);

    expect([environment, lowest]).toEqual([{ PORT: "0", HMR_PORT: "65535" }, { HMR_PORT: "1" }]);
    expect(portOf("PORT", environment)).toBe(0);
    expect(() => { loadPorts(project("HMR_PORT=0\n"), PORT_NAMES, {}); }).toThrow('HMR_PORT is "0" in .env: a port is a whole number from 1 to 65535.');
  });

  test("reads and checks only the ports that the command asks for: the others stay as they are, even when they are wrong", () => {
    const environment: Record<string, string | undefined> = { HMR_PORT: "not a port" };
    loadPorts(project("PORT=3177\nHMR_PORT=43a1\n"), ["PORT"], environment);

    expect(environment).toEqual({ PORT: "3177", HMR_PORT: "not a port" });
  });

  test("a file that starts with the mark of UTF-8 (BOM), as some editors write it, gives its first line too", () => {
    const environment: Record<string, string | undefined> = {};
    loadPorts(project("\uFEFFPORT=3177\nHMR_PORT=24777\n"), PORT_NAMES, environment);

    expect(environment).toEqual({ PORT: "3177", HMR_PORT: "24777" });
  });

  test("by default, reads every port, and gives them to the environment of the process", () => {
    vi.stubEnv("PORT", "");
    vi.stubEnv("HMR_PORT", "");
    loadPorts(project("PORT=3177\nHMR_PORT=24777\n"));

    expect([process.env.PORT, process.env.HMR_PORT]).toEqual(["3177", "24777"]);
  });

  test("the .env.example of a new project gives each port, with its default", () => {
    const environment: Record<string, string | undefined> = {};
    loadPorts(project(readFileSync(join(import.meta.dirname, "../../template/project/env.example"), "utf8")), PORT_NAMES, environment);

    expect(environment).toEqual(Object.fromEntries(Object.entries(PORTS).map(([name, port]) => [name, String(port)])));
  });
});

describe("portOf", () => {
  test("gives the port of a variable of the environment, else its default", () => {
    expect([portOf("PORT", { PORT: "3177" }), portOf("PORT", {}), portOf("HMR_PORT", { HMR_PORT: "" }), portOf("HMR_PORT", {})]).toEqual([3177, 3000, 24678, 24678]);
  });

  test("by default, reads the environment of the process", () => {
    vi.stubEnv("HMR_PORT", "24777");

    expect(portOf("HMR_PORT")).toBe(24777);
  });
});
