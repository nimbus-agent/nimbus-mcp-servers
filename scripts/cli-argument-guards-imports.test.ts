/** The import walk the argument sweep uses to find the connectors that spawn. */

import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importsReach } from "./cli-argument-guards/imports.ts";

/**
 * The discovery above, on files written for it: every real CLI connector imports the chokepoint or
 * `run-cli-json.ts` directly, so only here is the indirect case shown at all.
 */
describe("importsReach", () => {
  function tree(files: Record<string, string>): { at: (name: string) => string; done: () => void } {
    const dir = mkdtempSync(join(tmpdir(), "nimbus-imports-reach-"));
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(dir, name), content);
    }
    return {
      at: (name) => join(dir, name),
      done: () => rmSync(dir, { recursive: true, force: true }),
    };
  }

  test("follows a chain through a helper, in every import form", () => {
    const t = tree({
      "target.ts": "export const spawnIt = 1;",
      "helper.ts": 'export { spawnIt } from "./target.ts";',
      "chain.ts": 'import { spawnIt } from "./helper.ts"; export const x = spawnIt;',
      "dynamic.ts": 'export const load = () => import("./helper.ts");',
      "required.ts": 'const h = require("./helper.ts"); export const y = h;',
      "extensionless.ts": 'import { spawnIt } from "./helper"; export const z = spawnIt;',
      "shebang.ts": '#!/usr/bin/env bun\nimport "./chain.ts";',
    });
    try {
      for (const file of [
        "chain.ts",
        "dynamic.ts",
        "required.ts",
        "extensionless.ts",
        "shebang.ts",
      ]) {
        expect({ file, reaches: importsReach(t.at(file), t.at("target.ts")) }).toEqual({
          file,
          reaches: true,
        });
      }
    } finally {
      t.done();
    }
  });

  test("does not reach through a type-only import, a package, or a cycle that never gets there", () => {
    const t = tree({
      "target.ts": "export type Spawn = () => void;",
      "typed.ts": 'import type { Spawn } from "./target.ts"; export type S = Spawn;',
      "package.ts": 'import { spawn } from "node:child_process"; export const s = spawn;',
      "a.ts": 'import "./b.ts";',
      "b.ts": 'import "./a.ts";',
    });
    try {
      for (const file of ["typed.ts", "package.ts", "a.ts"]) {
        expect({ file, reaches: importsReach(t.at(file), t.at("target.ts")) }).toEqual({
          file,
          reaches: false,
        });
      }
    } finally {
      t.done();
    }
  });

  test("fails, rather than ending the search, on an import that names no file", () => {
    const t = tree({ "broken.ts": 'import "./missing.ts";' });
    try {
      expect(() => importsReach(t.at("broken.ts"), t.at("target.ts"))).toThrow(
        "imports ./missing.ts, which names no file",
      );
    } finally {
      t.done();
    }
  });
});
