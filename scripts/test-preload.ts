/**
 * Loaded by `bun test` before the test files (see `bunfig.toml`), in every test process.
 */

import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { connectorVariables, SYSTEM_TMPDIR_ENV, scrubConnectorEnv } from "./test-environment.ts";

// Read before the scrub, which removes every NIMBUS_ variable a parent test process set.
const systemTmp = process.env[SYSTEM_TMPDIR_ENV] ?? tmpdir();

// A developer's real credentials would otherwise answer a test that asserts there are none.
scrubConnectorEnv(process.env, connectorVariables(fileURLToPath(new URL("..", import.meta.url))));

// A temp directory of this process's own. Under `--parallel` the test processes run at the same
// time, and a test that asserts it left nothing in the temp directory would see the others' files.
const TEMP_VARIABLES = ["TMPDIR", "TEMP", "TMP"] as const;
const inherited = TEMP_VARIABLES.map((name) => [name, process.env[name]] as const);
const own = mkdtempSync(join(tmpdir(), "nimbus-test-"));
for (const name of TEMP_VARIABLES) process.env[name] = own;
process.env[SYSTEM_TMPDIR_ENV] = systemTmp;

afterAll(() => {
  for (const [name, value] of inherited) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  // Best effort: on Windows a child a test started can still hold a file open here.
  try {
    rmSync(own, { recursive: true, force: true });
  } catch {
    // Left for the operating system's temp cleanup.
  }
});
