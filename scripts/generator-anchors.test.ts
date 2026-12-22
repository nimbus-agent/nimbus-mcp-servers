/**
 * The lines `create-nimbus-connector` anchors its printed edits on.
 *
 * The generator writes a connector and prints, as exact replace/with text, every other edit this
 * repository needs (docs/adding-a-connector.md). Each edit finds its place by a line that must occur
 * exactly once. When one of these lines moves or changes, the published generator can only describe
 * the step in words, and its release gate fails, so such a change needs a generator release with it.
 * Nothing else here would notice: the generator lives in another repository.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const read = (file: string): string =>
  readFileSync(join(ROOT, file), "utf8").replaceAll("\r\n", "\n");

const ANCHORS: readonly (readonly [what: string, file: string, line: RegExp])[] = [
  [
    "the connector count",
    "scripts/connector-gates.test.ts",
    /expect\(connectorDirs\(ROOT\)\)\.toHaveLength\(\d+\)/g,
  ],
  ["how many are eligible", "docs/standalone-launcher.md", /all\s+\d+\s+are\s+eligible/g],
  [
    "how many write nothing",
    "docs/standalone-launcher.md",
    /\d+\s+declare\s+no\s+mutating\s+tools/g,
  ],
  [
    "how many go through the consent kit",
    "docs/standalone-launcher.md",
    /other\s+\d+\s+have\s+had/g,
  ],
  [
    "the table a write connector is listed in",
    "scripts/connector-write-scope/work.ts",
    /^export const WORK_WRITES: ConnectorWrites = \{$/gm,
  ],
  [
    "the list of connectors that spawn a CLI, with the binary",
    "scripts/connector-tool-contract/exceptions.ts",
    /const CLI_BACKED = new Map<string, readonly string\[\]>\(\[/g,
  ],
  [
    "the list of connectors the argument guard expects to spawn",
    "scripts/cli-argument-guards.test.ts",
    /const EXPECTED_SPAWNING = \[/g,
  ],
];

describe("what create-nimbus-connector's printed edits anchor on", () => {
  test.each(ANCHORS)("%s is one line of %s", (_what, file, line) => {
    expect([...read(file).matchAll(line)]).toHaveLength(1);
  });

  test("the write-scope table imports each registrar from its connector's tools module", () => {
    const imports = read("scripts/connector-write-scope/work.ts").match(
      /^import \{ \w+ \} from "\.\.\/\.\.\/connectors\/[^"]+\/src\/tools\.ts";$/gm,
    );
    expect(imports?.length ?? 0).toBeGreaterThan(0);
  });
});
