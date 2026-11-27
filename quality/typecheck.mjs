// The Marko type check (mtc) checks the project in the build mode of TypeScript, which keeps its results in a file. At the next run, that
// mode checks nothing when no file of the include of the project changed, even when a package of node_modules changed: a package that
// breaks a type of the app passes. This command removes the results first, so that each run checks every file.
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import ts from "typescript";

/** @returns {Promise<number>} the exit code of the Marko type check */
export function run() {
  const results = resultsFile();
  if (results !== undefined) rmSync(results, { force: true });
  return new Promise(resolve => { spawn("npx", ["--no", "mtc"], { stdio: "inherit" }).on("close", code => { resolve(code ?? 1); }); });
}

/** The file where the Marko type check keeps its results: that of the tsconfig.json that it reads, with the options that it forces. */
function resultsFile() {
  const configFile = ts.findConfigFile(process.cwd(), path => ts.sys.fileExists(path));
  if (configFile === undefined) return undefined;
  const config = ts.getParsedCommandLineOfConfigFile(configFile, { composite: true, incremental: true }, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
  return config && ts.getTsBuildInfoEmitOutputFilePath(config.options);
}
