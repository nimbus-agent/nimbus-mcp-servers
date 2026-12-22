/**
 * The Nimbus gateway lists the write tools by reading this package's source, and starts from the
 * declaration of the write registrar in `shared/consent-kit.ts`. Moving the function to another
 * module and re-exporting it leaves every test here green and breaks that scan.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("the write registrar's declaration", () => {
  test("is written in shared/consent-kit.ts, not re-exported into it", () => {
    const source = readFileSync(join(import.meta.dir, "consent-kit.ts"), "utf8");
    expect(source).toMatch(/^export function createWriteToolRegistrar\s*\(/m);
    expect(source).not.toMatch(/export\s*\{[^}]*\bcreateWriteToolRegistrar\b/);
  });
});
