import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { readMarko } from "./marko.mjs";

const root = mkdtempSync(join(tmpdir(), "caits-marko-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "src/frontend/shared/presentation/component/badge"), { recursive: true });
writeFileSync(join(root, "src/frontend/marko.json"), '{ "tags-dir": "./shared/presentation/component" }\n');
writeFileSync(join(root, "src/frontend/shared/presentation/component/badge/index.marko"), "<strong>Badge</strong>\n");

describe("readMarko", () => {
  test("gives the imports of a template, as it writes them", () => {
    const file = join(root, "src/frontend/notes/presentation/view/notes-block/NotesBlock.marko");

    expect(readMarko(file, 'import Text from "#context/presentation/component/text/Text.marko";\n\n<Text/>\n', root).imports)
      .toEqual(["#context/presentation/component/text/Text.marko"]);
  });

  test("a tag that Marko finds, without an import, counts as an import of its file, from the root of the project", () => {
    const file = join(root, "src/frontend/notes/presentation/view/notes-block/NotesBlock.marko");

    expect(readMarko(file, "<badge/>\n<p>Notes</p>\n", root).imports).toEqual(["/src/frontend/shared/presentation/component/badge/index.marko"]);
  });

  test("gives the comments of a template: those of its code, and its own", () => {
    const file = join(root, "src/frontend/notes/presentation/view/notes-block/NotesBlock.marko");

    expect(readMarko(file, "// a view\nstatic const max = 3; // at most\n<p>${/* the max */ max}</p>\n<!-- the end -->\n", root).comments.sort())
      .toEqual([" a view", " at most", " the end ", " the max "].sort());
  });

  test("gives the line of each import, of each tag that Marko finds, and of each comment", () => {
    const file = join(root, "src/frontend/notes/presentation/view/notes-block/NotesBlock.marko");
    const { imports, comments, lines } = readMarko(file, 'import Text from "#context/presentation/component/text/Text.marko";\n\n<p>Notes</p>\n<!-- a badge -->\n<badge/>\n<badge/>\n', root);

    expect(imports.map((specifier, index) => [specifier, lines.imports[index]]))
      .toEqual([["#context/presentation/component/text/Text.marko", 1], ["/src/frontend/shared/presentation/component/badge/index.marko", 5]]);
    expect(comments.map((comment, index) => [comment, lines.comments[index]])).toEqual([[" a badge ", 4]]);
  });

  test("a tag of the template itself, or one that Marko does not know, counts as no import", () => {
    const file = join(root, "src/frontend/shared/presentation/component/badge/index.marko");

    expect(readMarko(file, "<badge/>\n<unknown-element/>\n", root).imports).toEqual([]);
  });

  test("a <style> block is a stylesheet: what it loads are imports, at their line, which the stylesheet imports give too", () => {
    const file = join(root, "src/frontend/notes/presentation/view/notes-block/NotesBlock.marko");
    const paths = new Set(["src/routes/_frontend/style/_values.scss", "src/frontend/notes/presentation/view/notes-block/_theme.scss"]);
    const text = 'import "./NotesBlock.scss";\n<style>\n  @import "./reset.css";\n</style>\n<style.scss>\n  @use "values";\n  // @use "hidden";\n  @use "theme";\n</style>\n<p>Notes</p>\n';
    const { imports, stylesheetImports, comments, lines } = readMarko(file, text, root, paths);

    expect(imports.map((specifier, index) => [specifier, lines.imports[index]]))
      .toEqual([["./NotesBlock.scss", 1], ["./reset.css", 3], ["/src/routes/_frontend/style/values", 6], ["./theme", 8]]);
    expect(stylesheetImports).toEqual(["./reset.css", "/src/routes/_frontend/style/values", "./theme"]);
    expect(comments.map((comment, index) => [comment, lines.comments[index]])).toEqual([[' @use "hidden";', 7]]);
  });

  test("an import.meta.glob of a template imports its patterns", () => {
    const file = join(root, "src/frontend/notes/presentation/view/notes-block/NotesBlock.marko");
    const { imports, globs } = readMarko(file, 'static const stores = import.meta.glob("/src/frontend/*/presentation/store/*.ts");\n<p>Notes</p>\n', root);

    expect(imports).toEqual(["/src/frontend/*/presentation/store/*.ts"]);
    expect(globs).toEqual([{ pattern: "/src/frontend/*/presentation/store/*.ts", ignore: [] }]);
  });
});
