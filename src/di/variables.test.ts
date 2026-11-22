import { afterEach, describe, expect, test, vi } from "vitest";
import { publicVariablesOf, withPageVariables } from "./variables.js";

afterEach(() => { vi.unstubAllEnvs(); });

describe("the variables that the frontend reads", () => {
  test("are ENVIRONMENT and those whose name starts with CAITS_PUBLIC_: the others stay in the backend", () => {
    expect(publicVariablesOf({ ENVIRONMENT: "prod", CAITS_PUBLIC_API_URL: "https://api", API_KEY: "secret", PUBLIC_URL: "x", MY_CAITS_PUBLIC_X: "y", ENVIRONMENTS: "z" }))
      .toStrictEqual({ ENVIRONMENT: "prod", CAITS_PUBLIC_API_URL: "https://api" });
  });

  test("leave out a variable without a value", () => {
    expect(publicVariablesOf({ ENVIRONMENT: "prod", CAITS_PUBLIC_API_URL: undefined })).toStrictEqual({ ENVIRONMENT: "prod" });
  });

  test("go with the context of each request, which Marko sends to the browser with its other globals", () => {
    vi.stubEnv("ENVIRONMENT", "prod");
    vi.stubEnv("CAITS_PUBLIC_API_URL", "https://api");
    vi.stubEnv("API_KEY", "secret");
    const createContext = (path: string) => ({ path, serializedGlobals: { params: true, url: true } });

    const context = withPageVariables(createContext)("/home");

    expect(context).toStrictEqual({
      path: "/home",
      serializedGlobals: { params: true, url: true, caitsVariables: true },
      caitsVariables: { ENVIRONMENT: "prod", CAITS_PUBLIC_API_URL: "https://api" }
    });
  });

  test("are those of the process when the request comes", () => {
    const createContext = withPageVariables(() => ({ serializedGlobals: {} }));
    vi.stubEnv("ENVIRONMENT", "dev");
    const first = createContext();
    vi.stubEnv("ENVIRONMENT", "prod");

    expect([first, createContext()]).toMatchObject([{ caitsVariables: { ENVIRONMENT: "dev" } }, { caitsVariables: { ENVIRONMENT: "prod" } }]);
  });
});
