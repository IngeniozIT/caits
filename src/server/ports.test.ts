import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { loadPorts, PORTS, portOf } from "./ports.js";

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
    loadPorts(project("# The ports of this computer\nPORT=3177\nHMR_PORT=\"24777\"\nE2E_PORT=4311\nDATA_DIR=/data\n"), environment);

    expect(environment).toEqual({ PORT: "3177", HMR_PORT: "24777", E2E_PORT: "4311" });
  });

  test("a variable of the environment wins over the file; an empty one, in the environment or in the file, counts as none", () => {
    const environment: Record<string, string | undefined> = { PORT: "8080", HMR_PORT: "", E2E_PORT: "" };
    loadPorts(project("PORT=3177\nHMR_PORT=24777\nE2E_PORT=\n"), environment);

    expect(environment).toEqual({ PORT: "8080", HMR_PORT: "24777", E2E_PORT: "" });
  });

  test("without a .env file, leaves the environment as it is", () => {
    const environment: Record<string, string | undefined> = { HMR_PORT: "24777" };
    loadPorts(project(), environment);

    expect(environment).toEqual({ HMR_PORT: "24777" });
  });

  test.for([["0"], ["65536"], ["80a"], ["a80"], ["-80"], ["8.5"]])("a port %s is an error, which names the variable and where it is", ([port]) => {
    expect(() => { loadPorts(project(`E2E_PORT=${port}\n`), {}); }).toThrow(`E2E_PORT is "${port}" in .env: a port is a whole number from 1 to 65535.`);
    expect(() => { loadPorts(project(), { PORT: port }); }).toThrow(`PORT is "${port}" in the environment: a port is a whole number from 1 to 65535.`);
  });

  test("a port is a whole number from 1 to 65535", () => {
    const environment: Record<string, string | undefined> = { PORT: "1" };
    loadPorts(project("HMR_PORT=65535\n"), environment);

    expect(environment).toEqual({ PORT: "1", HMR_PORT: "65535" });
  });

  test("by default, gives its ports to the environment of the process", () => {
    vi.stubEnv("PORT", "");
    loadPorts(project("PORT=3177\n"));

    expect(process.env.PORT).toBe("3177");
  });

  test("the .env.example of a new project gives each port, with its default", () => {
    const environment: Record<string, string | undefined> = {};
    loadPorts(project(readFileSync(join(import.meta.dirname, "../../template/project/env.example"), "utf8")), environment);

    expect(environment).toEqual(Object.fromEntries(Object.entries(PORTS).map(([name, port]) => [name, String(port)])));
  });
});

describe("portOf", () => {
  test("gives the port of a variable of the environment, else its default", () => {
    expect([portOf("PORT", { PORT: "3177" }), portOf("PORT", {}), portOf("HMR_PORT", { HMR_PORT: "" }), portOf("E2E_PORT", {})]).toEqual([3177, 3000, 24678, 4310]);
  });

  test("by default, reads the environment of the process", () => {
    vi.stubEnv("E2E_PORT", "4311");

    expect(portOf("E2E_PORT")).toBe(4311);
  });
});
