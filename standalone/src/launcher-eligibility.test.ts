import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { standaloneEligibility } from "./launcher.ts";

describe("eligibility reads the connector's whole src folder", () => {
  test("a connector whose write is registered in a module under src/tools is recognised", () => {
    const root = mkdtempSync(join(tmpdir(), "elig-"));
    try {
      mkdirSync(join(root, "split-up", "src", "tools"), { recursive: true });
      writeFileSync(
        join(root, "split-up", "nimbus.extension.json"),
        JSON.stringify({ hitlRequired: ["write"] }),
      );
      writeFileSync(join(root, "split-up", "src", "tools.ts"), "registerIssueTools(kit);\n");
      const part = join(root, "split-up", "src", "tools", "issues.ts");
      writeFileSync(part, 'reg("x_create", handler);\n');
      expect(standaloneEligibility("split-up", root).eligible).toBe(false);
      writeFileSync(part, 'registerWriteTool("x_create", cfg, "d", s, h);\n');
      expect(standaloneEligibility("split-up", root)).toEqual({
        eligible: true,
        reason: "hardened",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
