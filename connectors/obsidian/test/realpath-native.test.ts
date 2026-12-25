import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const TOOLS_DIR = join(import.meta.dir, "..", "src", "tools");

describe("resolving a path inside the gateway's Windows sandbox", () => {
  // `realpathSync` reads every folder from `C:\` down, which the sandbox refuses (EPERM), so every
  // append failed there. No test here runs inside that sandbox, so the source is what is pinned.
  it("uses only realpathSync.native", () => {
    for (const name of readdirSync(TOOLS_DIR)) {
      const source = readFileSync(join(TOOLS_DIR, name), "utf8");
      expect(source.match(/\brealpathSync\s*\(/g) ?? []).toEqual([]);
    }
  });
});
