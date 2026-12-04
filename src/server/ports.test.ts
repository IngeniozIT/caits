import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ENV_FILE, envFileIn, fileVariables, loadVariables, PORTS, portOf, type Variable } from "./ports.js";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/** A file of variables, with this text, or a path without a file. */
function envFile(text?: string): string {
  const folder = mkdtempSync(join(tmpdir(), "caits-variables-"));
  folders.push(folder);
  const file = join(folder, "dev.env");
  if (text !== undefined) writeFileSync(file, text);
  return file;
}

const ALL: readonly Variable[] = ["PORT", "HMR_PORT", "MUTATION_CONCURRENCY", "ENVIRONMENT"];

describe("fileVariables", () => {
  test("gives the variables that the file sets, and that the environment does not set itself: an empty one counts as none", () => {
    const environment: Record<string, string | undefined> = { PORT: "8080", HMR_PORT: "" };
    const file = envFile("# The variables of this computer\nPORT=3177\nHMR_PORT=\"24777\"\nDATA_DIR=/data\nAPI_KEY=\n");

    expect(fileVariables(file, environment)).toEqual({ HMR_PORT: "24777", DATA_DIR: "/data" });
    expect(environment).toEqual({ PORT: "8080", HMR_PORT: "" });
  });

  test("without the file, gives no variable", () => {
    expect(fileVariables(envFile(), {})).toEqual({});
  });

  test("by default, reads the environment of the process", () => {
    vi.stubEnv("PORT", "8080");
    vi.stubEnv("HMR_PORT", "");

    expect(fileVariables(envFile("PORT=3177\nHMR_PORT=24777\n"))).toEqual({ HMR_PORT: "24777" });
  });
});

describe("loadVariables", () => {
  test("gives the environment every variable of the file: the app reads those that the command does not read", () => {
    const environment: Record<string, string | undefined> = {};
    loadVariables(envFile("# The ports of this computer\nPORT=3177\nHMR_PORT=\"24777\"\nMUTATION_CONCURRENCY=6\nENVIRONMENT=dev\nDATA_DIR=/data\n"), ALL, environment);

    expect(environment).toEqual({ PORT: "3177", HMR_PORT: "24777", MUTATION_CONCURRENCY: "6", ENVIRONMENT: "dev", DATA_DIR: "/data" });
  });

  test("a variable of the environment wins over the file; an empty one, in the environment or in the file, counts as none", () => {
    const environment: Record<string, string | undefined> = { PORT: "8080", HMR_PORT: "", ENVIRONMENT: "e2e" };
    loadVariables(envFile("PORT=\nHMR_PORT=24777\nENVIRONMENT=dev\n"), ALL, environment);
    const empty: Record<string, string | undefined> = {};
    loadVariables(envFile("PORT=\nENVIRONMENT=\n"), ALL, empty);

    expect([environment, empty]).toEqual([{ PORT: "8080", HMR_PORT: "24777", ENVIRONMENT: "e2e" }, {}]);
  });

  test("without the file, leaves the environment as it is", () => {
    const environment: Record<string, string | undefined> = { HMR_PORT: "24777" };
    loadVariables(envFile(), ALL, environment);

    expect(environment).toEqual({ HMR_PORT: "24777" });
  });

  test.for([["65536"], ["80a"], ["a80"], ["-80"], ["8.5"]])("a port %s is an error, which names the variable and where it is", ([port]) => {
    const file = envFile(`HMR_PORT=${port}\n`);
    expect(() => { loadVariables(file, ALL, {}); }).toThrow(`HMR_PORT is "${port}" in ${file}: a port is a whole number from 1 to 65535.`);
    expect(() => { loadVariables(envFile(), ALL, { PORT: port }); }).toThrow(`PORT is "${port}" in the environment: a port is a whole number from 0 to 65535, 0 for any free port.`);
  });

  test("HMR_PORT 0 is an error: only the port of the server may be 0", () => {
    const file = envFile("HMR_PORT=0\n");

    expect(() => { loadVariables(file, ALL, {}); }).toThrow(`HMR_PORT is "0" in ${file}: a port is a whole number from 1 to 65535.`);
  });

  test("a port is a whole number from 1 to 65535; PORT may be 0, for any free port, as the server takes it", () => {
    const environment: Record<string, string | undefined> = { PORT: "0" };
    loadVariables(envFile("HMR_PORT=65535\n"), ALL, environment);
    const lowest: Record<string, string | undefined> = { HMR_PORT: "1" };
    loadVariables(envFile(), ALL, lowest);

    expect([environment, lowest]).toEqual([{ PORT: "0", HMR_PORT: "65535" }, { HMR_PORT: "1" }]);
  });

  test.for([["1"], ["32"], ["1%"], ["9%"], ["50%"], ["100%"]])("MUTATION_CONCURRENCY %s is a number of processes, or a share of the cores", ([value]) => {
    const environment: Record<string, string | undefined> = {};
    loadVariables(envFile(`MUTATION_CONCURRENCY=${value}\n`), ALL, environment);

    expect(environment).toEqual({ MUTATION_CONCURRENCY: value });
  });

  test.for([["0"], ["012"], ["12a"], ["a12"], ["-4"], ["2.5"], ["0%"], ["05%"], ["101%"], ["150%"], ["50 %"], ["%50"], ["half"]])("MUTATION_CONCURRENCY %s is an error, which names the variable and where it is", ([value]) => {
    const rule = "it is a number of processes from 1, or a share of the cores of the processor from 1% to 100%.";
    const file = envFile(`MUTATION_CONCURRENCY=${value}\n`);
    expect(() => { loadVariables(file, ALL, {}); }).toThrow(`MUTATION_CONCURRENCY is "${value}" in ${file}: ${rule}`);
    expect(() => { loadVariables(envFile(), ALL, { MUTATION_CONCURRENCY: value }); }).toThrow(`MUTATION_CONCURRENCY is "${value}" in the environment: ${rule}`);
  });

  test("checks only the variables that the command reads: the others go to the environment, or stay in it, even when they break their rule", () => {
    const environment: Record<string, string | undefined> = { HMR_PORT: "not a port" };
    loadVariables(envFile("PORT=3177\nHMR_PORT=43a1\nMUTATION_CONCURRENCY=all\nENVIRONMENT=dev\n"), ["PORT"], environment);

    expect(environment).toEqual({ PORT: "3177", HMR_PORT: "not a port", MUTATION_CONCURRENCY: "all", ENVIRONMENT: "dev" });
  });

  test("a variable that breaks its rule leaves the environment as it is: no variable of the file goes to it", () => {
    const environment: Record<string, string | undefined> = { DATA_DIR: "/data" };
    const file = envFile("ENVIRONMENT=dev\nPORT=80a\n");

    expect(() => { loadVariables(file, ALL, environment); }).toThrow(new Error(`PORT is "80a" in ${file}: a port is a whole number from 0 to 65535, 0 for any free port.`));
    expect(environment).toEqual({ DATA_DIR: "/data" });
  });

  test("a file that starts with the mark of UTF-8 (BOM), as some editors write it, gives its first line too", () => {
    const environment: Record<string, string | undefined> = {};
    loadVariables(envFile("\uFEFFPORT=3177\nHMR_PORT=24777\n"), ALL, environment);

    expect(environment).toEqual({ PORT: "3177", HMR_PORT: "24777" });
  });

  test("by default, gives the variables to the environment of the process", () => {
    vi.stubEnv("PORT", "");
    vi.stubEnv("ENVIRONMENT", "");
    loadVariables(envFile("PORT=3177\nENVIRONMENT=dev\n"), ["PORT", "ENVIRONMENT"]);

    expect([process.env.PORT, process.env.ENVIRONMENT]).toEqual(["3177", "dev"]);
  });

  test.for([["dev"], ["prod"], ["e2e"], ["test"]])("the file .infra/%s.env of a new project names its environment", ([name]) => {
    const environment: Record<string, string | undefined> = {};
    loadVariables(join(import.meta.dirname, `../../template/project/infra/${name}.env`), ALL, environment);

    expect(environment.ENVIRONMENT).toBe(name);
  });

  test("the .env.example of a new project gives each port, with its default, and leaves its other variables empty", () => {
    const environment: Record<string, string | undefined> = {};
    loadVariables(join(import.meta.dirname, "../../template/project/infra/env.example"), ALL, environment);

    expect(environment).toEqual(Object.fromEntries(Object.entries(PORTS).map(([name, port]) => [name, String(port)])));
  });
});

describe("envFileIn", () => {
  test.for([["--env"], ["--env="]])("gives the file of %s, and the other arguments in their order", ([option]) => {
    const file = envFile("");
    const args = option === "--env" ? [option, file] : [`${option}${file}`];

    expect(envFileIn(["--grep", "notes", ...args, "--force"])).toEqual({ file, rest: ["--grep", "notes", "--force"] });
  });

  test("without --env, gives .env, in the folder where the command runs, and every argument", () => {
    expect([ENV_FILE, envFileIn(["--grep", "notes"])]).toEqual([".env", { file: ".env", rest: ["--grep", "notes"] }]);
  });

  test("a file that --env gives must be there", () => {
    const file = envFile();

    expect(() => envFileIn(["--env", file])).toThrow(new Error(`The file of variables ${file}, which --env gives, is missing.`));
  });

  test.for([[["--env"]], [["--env", "--force"]]])("--env without its file is an error: %j", ([args]) => {
    expect(() => envFileIn(args)).toThrow(new Error("The option --env needs a file of variables: --env .infra/dev.env."));
  });

  test("--env comes once", () => {
    const [dev, prod] = [envFile(""), envFile("")];

    expect(() => envFileIn(["--env", dev, `--env=${prod}`])).toThrow(new Error(`The option --env comes once, not 2 times: ${dev}, ${prod}.`));
  });
});

describe("portOf", () => {
  test("gives the port of a variable of the environment, else its default", () => {
    expect([portOf("PORT", { PORT: "3177" }), portOf("PORT", {}), portOf("HMR_PORT", { HMR_PORT: "" }), portOf("HMR_PORT", {})]).toEqual([3177, 3000, 24678, 24678]);
  });

  test("gives the port 0 of the environment, for any free port, and not the default", () => {
    expect(portOf("PORT", { PORT: "0" })).toBe(0);
  });

  test("by default, reads the environment of the process", () => {
    vi.stubEnv("HMR_PORT", "24777");

    expect(portOf("HMR_PORT")).toBe(24777);
  });
});
