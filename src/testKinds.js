// The kinds of tests of a project: the name of each test says its kind, each kind is a project of Vitest (quality/caits/vite.ts), and
// each project has its npm script, which `caits init` writes (`npm run test:back:domain` runs `vitest run --project back:domain`).
// JavaScript, not TypeScript: Vite loads it with the configuration of a project, and the command of CAITS with Node, which strip no types
// in node_modules.

/**
 * The kinds of tests, each with the files of its tests. A side and a layer: the tests of the domain, of the use cases (application), of
 * the controllers, the views and the components (presentation), of the adapters (infra), of the context maps, and the integration tests of
 * the whole side ({name}.integration.test.ts), of the backend or of the frontend. Then the tests of the rules of the project in quality/.
 * Together, they hold each test that Vitest runs: the architecture refuses a test of another name.
 */
export const TEST_KINDS = Object.freeze({
  "back:domain": "src/backend/**/*.domain.test.ts",
  "back:application": "src/backend/**/*.application.test.ts",
  "back:presentation": "src/backend/**/*.presentation.test.ts",
  "back:infra": "src/backend/**/*.infra.test.ts",
  "back:context-map": "src/backend/*/context-map.test.ts",
  "back:integration": "src/backend/*.integration.test.ts",
  "front:domain": "src/frontend/**/*.domain.test.ts",
  "front:application": "src/frontend/**/*.application.test.ts",
  "front:presentation": "src/frontend/**/*.presentation.test.ts",
  "front:infra": "src/frontend/**/*.infra.test.ts",
  "front:context-map": "src/frontend/*/context-map.test.ts",
  "front:integration": "src/frontend/*.integration.test.ts",
  quality: "quality/**/*.test.mjs"
});

/**
 * The projects of Vitest of a project, one per kind of test: each takes the configuration of the project (`extends`), and runs the tests
 * of its kind. `vitest run --project back:infra` runs one kind, `--project 'front:*'` the kinds of a side, `--project '*:infra'` those of
 * a layer, and `--project '!*:infra'` all but those.
 * @returns {{ extends: true; test: { name: string; include: string[] } }[]}
 */
export function testProjects() {
  return Object.entries(TEST_KINDS).map(([name, files]) => ({ extends: true, test: { name, include: [files] } }));
}

/**
 * The npm script of each kind of test, `test:<kind>`, which runs its project with this configuration of Vite. After the integration
 * tests of a side, the script of the side, `test:back` or `test:front`, runs every kind of the side.
 * @param {string} config
 * @returns {Record<string, string>}
 */
export function testScripts(config) {
  const run = (/** @type {string} */ projects) => `vitest run --config ${config} --project ${projects}`;
  return Object.fromEntries(Object.keys(TEST_KINDS).flatMap(kind => {
    const [side, layer] = kind.split(":");
    /** @type {[string, string][]} */
    const scripts = [[`test:${kind}`, run(kind)]];
    if (layer === "integration") scripts.push([`test:${side}`, run(`'${side}:*'`)]);
    return scripts;
  }));
}
