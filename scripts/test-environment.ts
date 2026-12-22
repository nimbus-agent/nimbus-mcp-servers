/**
 * What `bun test` takes from the machine it runs on, and takes away again: the developer's own
 * connector credentials, and the temp directory every other process shares.
 *
 * `scripts/test-preload.ts` applies both before any test file loads.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** An environment variable written as a string (`"JIRA_API_TOKEN"`) or read off `process.env`. */
const VARIABLE =
  /["'`]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)["'`]|process\.env(?:\.|\[")([A-Z][A-Z0-9_]*)/g;

/** Set by `bun run test:sandbox`, whose tests are run to use the real credentials. */
export const HARNESS_ENV = "NIMBUS_TEST_HARNESS";

/**
 * The machine's temp directory, kept for a test that only names a path under it. A test's title
 * can carry such a path, and one under the process's own directory would change every run.
 */
export const SYSTEM_TMPDIR_ENV = "NIMBUS_TEST_SYSTEM_TMPDIR";

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

/**
 * What the operating system sets and the tests need to start a process or find a directory. A
 * connector may read one of these, which makes it none of its credentials.
 */
const SYSTEM_VARIABLES = new Set([
  "APPDATA",
  "COMSPEC",
  "HOME",
  "LOCALAPPDATA",
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USERPROFILE",
]);

/**
 * Every variable a connector or a shared kit names. Read from the source rather than listed, so a
 * connector added tomorrow has its credentials covered the day it lands.
 */
export function connectorVariables(root: string): Set<string> {
  const connectors = join(root, "connectors");
  const dirs = [
    join(root, "shared"),
    ...readdirSync(connectors, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(connectors, entry.name, "src")),
  ];
  const names = new Set<string>();
  for (const file of dirs.flatMap(sourceFiles)) {
    for (const match of readFileSync(file, "utf8").matchAll(VARIABLE)) {
      const name = match[1] ?? match[2];
      if (name !== undefined && !SYSTEM_VARIABLES.has(name)) names.add(name);
    }
  }
  return names;
}

/**
 * Remove from `env` what a test must not see: every variable a connector names, and every
 * `NIMBUS_` one. Does nothing under the sandbox harness.
 */
export function scrubConnectorEnv(
  env: Record<string, string | undefined>,
  names: ReadonlySet<string>,
): void {
  if ((env[HARNESS_ENV] ?? "") !== "") return;
  for (const key of Object.keys(env)) {
    // Upper-cased: Windows matches a variable's name whatever its case.
    const name = key.toUpperCase();
    if (names.has(name) || name.startsWith("NIMBUS_")) delete env[key];
  }
}
