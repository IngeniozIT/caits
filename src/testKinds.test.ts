import { posix } from "node:path";
import { describe, expect, test } from "vitest";
import { TEST_KINDS, testProjects, testScripts } from "./testKinds.js";

/** The kinds whose files hold this path. */
const kindsOf = (path: string) => Object.entries(TEST_KINDS).flatMap(([kind, files]) => posix.matchesGlob(path, files) ? [kind] : []);

describe("the kinds of tests", () => {
  test.for([
    ["src/backend/notes/domain/entity/Note.domain.test.ts", "back:domain"],
    ["src/backend/notes/command/add-note/add-note.application.test.ts", "back:application"],
    ["src/backend/notes/command/add-note/add-note.http.presentation.test.ts", "back:presentation"],
    ["src/backend/notes/infra/note-repository/file-note-repository.infra.test.ts", "back:infra"],
    ["src/backend/notes/context-map.test.ts", "back:context-map"],
    ["src/backend/backend.integration.test.ts", "back:integration"],
    ["src/frontend/notes/domain/value-object/Title.domain.test.ts", "front:domain"],
    ["src/frontend/notes/query/list-notes/list-notes.application.test.ts", "front:application"],
    ["src/frontend/notes/presentation/view/note-board/NoteBoard.presentation.test.ts", "front:presentation"],
    ["src/frontend/notes/infra/notes-gateway/http-notes-gateway.infra.test.ts", "front:infra"],
    ["src/frontend/notes/context-map.test.ts", "front:context-map"],
    ["src/frontend/frontend.integration.test.ts", "front:integration"],
    ["quality/architecture.test.mjs", "quality"]
  ])("the test %s is of one kind: %s", ([path, kind]) => {
    expect(kindsOf(path)).toEqual([kind]);
  });

  test.for(["test/notes.test.ts", "src/backend/notes/event.test.ts", "src/backend/notes/domain/entity/Note.test.ts", "src/frontend/notes.test.ts", "test/e2e/notes.spec.ts"])("the test %s is of no kind", path => {
    expect(kindsOf(path)).toEqual([]);
  });

  test("each kind is a project of Vitest, which takes the configuration of the project, and runs the tests of its kind", () => {
    expect(testProjects()).toEqual(Object.entries(TEST_KINDS).map(([name, files]) => ({ extends: true, test: { name, include: [files] } })));
    expect(testProjects().map(project => project.test.name)).toEqual([
      "back:domain", "back:application", "back:presentation", "back:infra", "back:context-map", "back:integration",
      "front:domain", "front:application", "front:presentation", "front:infra", "front:context-map", "front:integration", "quality"
    ]);
  });

  test("each kind has its npm script, test:<kind>, which runs its project, and each side its script, after its integration tests", () => {
    const run = (projects: string) => `vitest run --config quality/vite.config.ts --project ${projects}`;

    expect(testScripts("quality/vite.config.ts")).toStrictEqual({
      "test:back:domain": run("back:domain"),
      "test:back:application": run("back:application"),
      "test:back:presentation": run("back:presentation"),
      "test:back:infra": run("back:infra"),
      "test:back:context-map": run("back:context-map"),
      "test:back:integration": run("back:integration"),
      "test:back": run("'back:*'"),
      "test:front:domain": run("front:domain"),
      "test:front:application": run("front:application"),
      "test:front:presentation": run("front:presentation"),
      "test:front:infra": run("front:infra"),
      "test:front:context-map": run("front:context-map"),
      "test:front:integration": run("front:integration"),
      "test:front": run("'front:*'"),
      "test:quality": run("quality")
    });
    expect(Object.keys(testScripts("quality/vite.config.ts"))).toEqual([
      "test:back:domain", "test:back:application", "test:back:presentation", "test:back:infra", "test:back:context-map",
      "test:back:integration", "test:back", "test:front:domain", "test:front:application", "test:front:presentation", "test:front:infra",
      "test:front:context-map", "test:front:integration", "test:front", "test:quality"
    ]);
  });
});
