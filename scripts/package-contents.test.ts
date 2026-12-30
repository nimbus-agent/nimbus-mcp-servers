import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { connectorDirs } from "./check-connector-consent.ts";
import { packedFiles } from "./packed-files.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

describe("published tarball", () => {
  const files = packedFiles();

  test("ships no test files", () => {
    expect(files.filter((f) => /\.(test|spec)\.ts$/.test(f))).toEqual([]);
  });

  test("ships every connector's entrypoint and manifest", () => {
    const missing = connectorDirs(ROOT).flatMap((id) =>
      [`connectors/${id}/src/server.ts`, `connectors/${id}/nimbus.extension.json`].filter(
        (f) => !files.includes(f),
      ),
    );
    expect(missing).toEqual([]);
  });

  // The root README sends a standalone user to `connectors/<id>/README.md` for a connector's tools
  // and variables. Those files were not in the package, so after an install the pointer led nowhere.
  test("ships every connector's README", () => {
    const missing = connectorDirs(ROOT)
      .map((id) => `connectors/${id}/README.md`)
      .filter((f) => !files.includes(f));
    expect(missing).toEqual([]);
  });

  // A connector that reads a variable of its own must name it in its README: outside the gateway
  // the README is the only place a user can learn it before the first error.
  test("a connector README names the variables its server file and tools read directly", () => {
    const read = /(?:requireProcessEnv|requiredEnv|requiredBaseUrl)\(\s*"([A-Z][A-Z0-9_]+)"/g;
    const unnamed = connectorDirs(ROOT).flatMap((id) => {
      const readme = readFileSync(join(ROOT, "connectors", id, "README.md"), "utf8");
      return ["server.ts", "tools.ts"].flatMap((file) => {
        let source: string;
        try {
          source = readFileSync(join(ROOT, "connectors", id, "src", file), "utf8");
        } catch {
          return [];
        }
        return [...source.matchAll(read)]
          .map((m) => m[1] ?? "")
          .filter((name) => !name.startsWith("NIMBUS_MCP_") && !readme.includes(name))
          .map((name) => `${id}: ${name}`);
      });
    });
    expect(unnamed).toEqual([]);
  });

  // `docs/configuration.md` and `docs/index.md` send the reader to that README for the credentials,
  // also for a connector that only hands them on to a CLI and never reads one itself. A name counts
  // between backticks, and in the `export NAME=...` block that create-nimbus-connector writes. The
  // README of a connector that reads none says so.
  test("every connector README names its environment variables, or says there are none", () => {
    const silent = connectorDirs(ROOT).filter((id) => {
      const readme = readFileSync(join(ROOT, "connectors", id, "README.md"), "utf8");
      const named = /`[A-Z][A-Z0-9]*_[A-Z0-9_]+`|^export [A-Z][A-Z0-9]*_[A-Z0-9_]+=/m;
      return !named.test(readme) && !readme.includes("reads no environment variable");
    });
    expect(silent).toEqual([]);
  });

  test("ships the launcher the bin field points at", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      bin: Record<string, string>;
    };
    for (const target of Object.values(pkg.bin)) {
      expect(files).toContain(target.replace(/^\.\//, ""));
    }
  });

  test("ships shared/, which every connector imports by relative path", () => {
    expect(files.some((f) => f.startsWith("shared/"))).toBe(true);
  });

  // `standalone/package.json` declares a SECOND package identity (@nimbus-dev/mcp-connector) with
  // its own dependencies and a bin pointing at a dist/ that has never been built. Shipping any
  // nested manifest puts a package boundary inside this package; it is excluded deliberately.
  test("ships no nested package.json", () => {
    expect(files.filter((f) => f.endsWith("package.json") && f.includes("/"))).toEqual([]);
  });
});
