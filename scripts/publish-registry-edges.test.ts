import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addToRegistry, checkPublish, derivePublicKey } from "./publish-registry.ts";

// Two refusals the other publish-registry tests do not reach: a manifest that cannot name its own id and
// version, and a package path that is a directory rather than a file.

/** Throwaway test material, not a real key: thirty-two 0x01 bytes. */
const ROOT_SEED_B64 = Buffer.alloc(32, 1).toString("base64");

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "publish-registry-edges-"));
});
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function connectorWith(manifest: unknown): string {
  const dir = join(scratch, "connector");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "nimbus.extension.json"), JSON.stringify(manifest));
  return dir;
}

describe("a manifest that does not name an id and a version", () => {
  for (const [why, manifest] of [
    ["no id", { version: "0.2.0" }],
    ["no version", { id: "com.nimbus.readwise" }],
    ["a numeric version", { id: "com.nimbus.readwise", version: 2 }],
    ["a numeric id", { id: 7, version: "0.2.0" }],
  ] as const) {
    test(`${why} is refused by the keyless check, before the registry is read`, () => {
      // The registry directory does not exist: reading it would fail differently.
      expect(() => checkPublish(join(scratch, "no-registry"), connectorWith(manifest))).toThrow(
        "nimbus.extension.json needs a string `id` and `version`",
      );
    });
  }
});

describe("addToRegistry with a package that is not a file", () => {
  test("a directory in the package's place is refused as not a regular file, and nothing runs", async () => {
    const registry = join(scratch, "registry");
    mkdirSync(registry);
    writeFileSync(
      join(registry, "index.json"),
      JSON.stringify({ rootKey: derivePublicKey(ROOT_SEED_B64), sequence: 1, extensions: {} }),
    );
    const rootKeyFile = join(scratch, "root.key");
    writeFileSync(rootKeyFile, `${ROOT_SEED_B64}\n`, { mode: 0o600 });
    const packageFile = join(scratch, "package.tgz");
    mkdirSync(packageFile);
    const ran: string[][] = [];

    await expect(
      addToRegistry(
        {
          cli: "/opt/nimbus",
          registryDir: registry,
          rootKeyFile,
          packageFile,
          scoresFile: join(scratch, "scores.json"),
          packageSha256: "a".repeat(64),
          connectorDir: connectorWith({ id: "com.nimbus.readwise", version: "0.2.0" }),
        },
        {
          log: () => {},
          run: async (argv) => {
            ran.push(argv);
            return 0;
          },
        },
      ),
    ).rejects.toThrow(`the package ${packageFile} is not a regular file`);
    expect(ran).toEqual([]);
  });
});
