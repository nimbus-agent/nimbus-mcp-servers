import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { registersWriteTool, standaloneEligibility } from "./launcher.ts";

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

describe("a registrar that is only carried around registers nothing", () => {
  test("returning it, or unpacking it from a kit, is not a registration", () => {
    const returned = "return {\n  reg,\n  registerWriteTool,\n};\n";
    const unpacked = "const {\n  registerWriteTool,\n} = kit;\n";
    expect(registersWriteTool(returned)).toBe(false);
    expect(registersWriteTool(unpacked)).toBe(false);
  });

  test("handing it to a kit, or calling it beside those shapes, still is", () => {
    expect(registersWriteTool("registerImapTools({\n  reg,\n  registerWriteTool,\n});\n")).toBe(
      true,
    );
    expect(
      registersWriteTool(
        'const { a } = kit;\nregisterWriteTool("x_create", cfg);\nreturn { a };\n',
      ),
    ).toBe(true);
  });
});
