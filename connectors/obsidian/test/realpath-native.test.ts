import { afterEach, describe, expect, it } from "bun:test";
import * as fs from "node:fs";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { realPath } from "../src/tools/vault-paths.ts";

const TOOLS = join(import.meta.dir, "..", "src", "tools");

describe("obsidian path checks inside the gateway's Windows sandbox", () => {
  // `realpathSync` reads every folder from `C:\` down, which the sandbox refuses (EPERM), so every
  // caller goes through `realPath`, which asks the operating system first.
  it("resolves a path in one place, natively first", () => {
    for (const name of readdirSync(TOOLS).filter((f) => f.endsWith(".ts"))) {
      const source = readFileSync(join(TOOLS, name), "utf8");
      const calls = source.match(/\brealpathSync(\.native)?\s*\(/g) ?? [];
      expect({ name, calls }).toEqual({
        name,
        calls: name === "vault-paths.ts" ? ["realpathSync.native(", "realpathSync("] : [],
      });
    }
  });
});

describe("realPath", () => {
  const native = fs.realpathSync.native;
  afterEach(() => {
    fs.realpathSync.native = native;
  });

  it("asks the JavaScript resolver when the drive cannot answer the native call", () => {
    fs.realpathSync.native = (() => {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    }) as unknown as typeof native;
    expect(realPath(TOOLS)).toBe(fs.realpathSync(TOOLS));
  });

  it("reports the native error when both fail", () => {
    expect(() => realPath(join(TOOLS, "not-here"))).toThrow(/ENOENT/);
  });
});
