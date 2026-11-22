import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { kernel } from "./src/vite.js";

// The tests of the kernel find the contexts of a small sample project, not those of an app. The sample imports the kernel by its name,
// as an app does: the name leads to the files of this folder, also in a copy of it (the sandbox of the mutation tests).
export default defineConfig({
  plugins: [kernel({ source: "test/project" })],
  resolve: {
    alias: [
      { find: /^@ingenioz-it\/caits\/quality\//, replacement: fileURLToPath(new URL("./quality/", import.meta.url)) },
      { find: /^@ingenioz-it\/caits\//, replacement: fileURLToPath(new URL("./src/", import.meta.url)) }
    ]
  },
  test: {
    // The tests of the architecture check the engine of quality/ with the default rules, which `caits update` writes in a project.
    include: ["bin/**/*.test.ts", "quality/**/*.test.mjs", "src/**/*.test.ts"],
    // The environment of the backend of the sample project: an app gives it in .infra/test.env.
    env: { ENVIRONMENT: "test" },
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,js}"],
      // The glue that only Vite or Playwright loads stays out: the projects that test:template makes run it.
      exclude: ["src/**/*.test.ts", "src/**/*.d.ts", "src/testing/e2e.js", "src/vite.js", "src/adapter.js", "src/server/entry.ts"],
      reporter: ["text-summary", "text", "html"],
      reportsDirectory: "reports/coverage",
      thresholds: { statements: 100, branches: 100, functions: 100, lines: 100 }
    }
  }
});
