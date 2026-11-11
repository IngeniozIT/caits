import compiler from "@marko/compiler";
import { dirname, relative } from "node:path";
import { factsOf, stylesOf } from "../facts.mjs";
import { readScss } from "./scss.mjs";

/**
 * Reads a Marko template (its absolute path, and its text) with the Marko compiler: it parses the markup and the JavaScript in it,
 * and translates nothing.
 * A tag that Marko finds by discovery (in a tags/ folder, or in the folder of tags that a marko.json gives: the components of the
 * frontend context shared) is a dependency without an import: it counts as one, from the root of the project (/src/…). The rules on
 * the direction of the imports read it, at the line of its first tag; the rule on ../ does not, since nobody wrote it.
 * A <style> block is a stylesheet of the folder of the template, which Vite compiles with Sass: what it loads (`@use`, `@forward`,
 * `@import`) counts as imports of the template, at their line, and its comments as comments of the template. The paths of all the files
 * of the project tell where Sass finds what a block loads, as for a stylesheet.
 * @param {string} file
 * @param {string} text
 * @param {string} root the root of the project
 * @param {Set<string>} [paths] the paths of all the files of the project, from its root
 */
export function readMarko(file, text, root, paths = new Set()) {
  const { ast } = compiler.compileSync(text, file, { output: "source", ast: true, code: false, sourceMaps: false });
  const facts = factsOf(ast.program, text);
  const lookup = compiler.taglib.buildLookup(dirname(file));
  for (const name of new Set(facts.tags)) {
    const template = lookup.getTag(name)?.template;
    if (!template || template === file || template.includes("/node_modules/")) continue;
    facts.imports.push(`/${relative(root, template).replaceAll("\\", "/")}`);
    facts.lines.imports.push(facts.lines.tags[facts.tags.indexOf(name)]);
  }
  const path = relative(root, file).replaceAll("\\", "/");
  for (const { css, line } of stylesOf(ast.program)) {
    const sheet = readScss(path, css, paths);
    sheet.imports.forEach((specifier, index) => {
      facts.imports.push(specifier);
      facts.lines.imports.push(line + sheet.lines.imports[index] - 1);
      facts.stylesheetImports.push(specifier);
    });
    sheet.comments.forEach((comment, index) => {
      facts.comments.push(comment);
      facts.lines.comments.push(line + sheet.lines.comments[index] - 1);
    });
  }
  return facts;
}
