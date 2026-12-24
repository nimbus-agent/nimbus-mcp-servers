import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONNECTORS_VERSION } from "./package-version.ts";

const root = join(import.meta.dir, "..");

describe("the version every connector reports", () => {
  test("is the version in package.json", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
    expect(CONNECTORS_VERSION).toBe(pkg.version);
  });

  test("is rewritten by release-please with the rest of the release", () => {
    const config = JSON.parse(readFileSync(join(root, "release-please-config.json"), "utf8")) as {
      packages: Record<string, { "extra-files"?: unknown[] }>;
    };
    expect(config.packages["."]?.["extra-files"]).toContain("shared/package-version.ts");
    // The marker is what release-please looks for on the line it rewrites.
    const source = readFileSync(join(root, "shared", "package-version.ts"), "utf8");
    const line = source.split("\n").find((l) => l.startsWith("export const CONNECTORS_VERSION"));
    expect(line).toMatch(
      /^export const CONNECTORS_VERSION = "\d+\.\d+\.\d+"; \/\/ x-release-please-version\r?$/,
    );
  });
});
