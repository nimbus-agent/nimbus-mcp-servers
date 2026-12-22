/** Staging, packing and adding the package. */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  derivePublicKey,
  type PublishDeps,
  packForRegistry,
  READWISE_DIR,
  type RegistryIndex,
  stagePackage,
} from "./publish-registry.ts";
import {
  fakeBuild,
  ID,
  indexWith,
  OTHER_SEED_B64,
  PACKED_BYTES,
  PUB_B64,
  PUBLISHER,
  READWISE_MANIFEST,
  ROOT,
  readJsonObject,
  SEED_B64,
  sha256Of,
} from "./publish-registry-fixtures.ts";

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "publish-registry-test-"));
});
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** A connector directory shaped like connectors/readwise, in the scratch dir. */
function fakeConnector(version = "0.2.0"): string {
  const dir = join(scratch, "connector");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "nimbus.extension.json"),
    `${JSON.stringify({ id: ID, version, entrypoint: "dist/server.js", description: "é ✓" }, null, 2)}\n`,
  );
  writeFileSync(join(dir, "README.md"), "# Readwise\n");
  return dir;
}

describe("stagePackage", () => {
  test("stages manifest, README and dist; the repo manifest is byte-for-byte untouched", async () => {
    const connector = fakeConnector();
    const repoBytes = readFileSync(join(connector, "nimbus.extension.json"));
    const stage = join(scratch, "stage");
    await stagePackage({
      connectorDir: connector,
      stageDir: stage,
      publisher: PUBLISHER,
      build: fakeBuild,
    });

    expect(readFileSync(join(connector, "nimbus.extension.json")).equals(repoBytes)).toBe(true);
    const staged = readJsonObject(join(stage, "nimbus.extension.json"));
    expect(staged["publisher"]).toEqual(PUBLISHER);
    expect(staged["entry"]).toBe("dist/server.js");
    expect(staged["description"]).toBe("é ✓");
    expect(readdirSync(stage).sort()).toEqual([
      "LICENSE",
      "README.md",
      "dist",
      "nimbus.extension.json",
    ]);
    expect(existsSync(join(stage, "dist", "server.js"))).toBe(true);
  });

  test("the real Readwise connector has an offline eval suite, and staging copies it byte for byte", async () => {
    const suiteFile = join(READWISE_DIR, "evals", "offline.eval.json");
    expect(existsSync(suiteFile)).toBe(true);
    const stage = join(scratch, "stage");
    await stagePackage({
      connectorDir: READWISE_DIR,
      stageDir: stage,
      publisher: PUBLISHER,
      build: fakeBuild,
    });
    expect(
      readFileSync(join(stage, "evals", "offline.eval.json")).equals(readFileSync(suiteFile)),
    ).toBe(true);
    // The package version and the manifest's agree: the version that is published is the one tested.
    const pkg = readJsonObject(join(READWISE_DIR, "package.json"));
    expect(pkg["version"]).toBe(
      readJsonObject(join(READWISE_DIR, "nimbus.extension.json"))["version"],
    );
  });

  test("a connector without a LICENSE ships the repository's AGPL text", async () => {
    const connector = fakeConnector();
    const stage = join(scratch, "stage");
    await stagePackage({
      connectorDir: connector,
      stageDir: stage,
      publisher: PUBLISHER,
      build: fakeBuild,
    });
    const rootLicense = readFileSync(join(ROOT, "LICENSE"));
    expect(rootLicense.toString("utf8")).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
    expect(readFileSync(join(stage, "LICENSE")).equals(rootLicense)).toBe(true);
  });

  test("copies evals/ when the connector has one, each suite byte-identical", async () => {
    const connector = fakeConnector();
    mkdirSync(join(connector, "evals", "nested"), { recursive: true });
    const suite = Buffer.from([0x7b, 0x0a, 0xc3, 0xa9, 0x0d, 0x0a, 0x7d]);
    writeFileSync(join(connector, "evals", "a.eval.json"), suite);
    writeFileSync(join(connector, "evals", "nested", "b.eval.json"), "{}\n");
    const stage = join(scratch, "stage");
    await stagePackage({
      connectorDir: connector,
      stageDir: stage,
      publisher: PUBLISHER,
      build: fakeBuild,
    });
    expect(readFileSync(join(stage, "evals", "a.eval.json")).equals(suite)).toBe(true);
    expect(readFileSync(join(stage, "evals", "nested", "b.eval.json"), "utf8")).toBe("{}\n");
  });

  test("stages nothing from the connector directory beyond the expected files", async () => {
    const connector = fakeConnector();
    mkdirSync(join(connector, "evals"), { recursive: true });
    writeFileSync(join(connector, "evals", "a.eval.json"), "{}\n");
    mkdirSync(join(connector, "src"), { recursive: true });
    writeFileSync(join(connector, "src", "secret.ts"), "export {};\n");
    writeFileSync(join(connector, ".env"), "TOKEN=x\n");
    const stage = join(scratch, "stage");
    await stagePackage({
      connectorDir: connector,
      stageDir: stage,
      publisher: PUBLISHER,
      build: fakeBuild,
    });
    expect(readdirSync(stage).sort()).toEqual([
      "LICENSE",
      "README.md",
      "dist",
      "evals",
      "nimbus.extension.json",
    ]);
  });

  test("refuses evals/ itself being a symlink", async () => {
    const connector = fakeConnector();
    const elsewhere = join(scratch, "elsewhere");
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, "a.eval.json"), "{}\n");
    try {
      symlinkSync(elsewhere, join(connector, "evals"), "dir");
    } catch {
      return; // Creating symlinks needs a privilege on Windows; the POSIX legs cover this.
    }
    await expect(
      stagePackage({
        connectorDir: connector,
        stageDir: join(scratch, "stage"),
        publisher: PUBLISHER,
        build: fakeBuild,
      }),
    ).rejects.toThrow(/not a regular directory/);
  });

  test("refuses a symlink nested inside evals/", async () => {
    const connector = fakeConnector();
    mkdirSync(join(connector, "evals", "nested"), { recursive: true });
    writeFileSync(join(scratch, "target"), "secret");
    try {
      symlinkSync(join(scratch, "target"), join(connector, "evals", "nested", "leak.json"));
    } catch {
      return; // Creating symlinks needs a privilege on Windows; the POSIX legs cover this.
    }
    await expect(
      stagePackage({
        connectorDir: connector,
        stageDir: join(scratch, "stage"),
        publisher: PUBLISHER,
        build: fakeBuild,
      }),
    ).rejects.toThrow(/is a symlink/);
  });

  test("a connector without evals/ stages none", async () => {
    const stage = join(scratch, "stage");
    await stagePackage({
      connectorDir: fakeConnector(),
      stageDir: stage,
      publisher: PUBLISHER,
      build: fakeBuild,
    });
    expect(existsSync(join(stage, "evals"))).toBe(false);
  });

  test("the real readwise connector has no LICENSE of its own, so it relies on the root one", () => {
    expect(
      readdirSync(join(ROOT, "connectors", "readwise")).filter((n) => /^LICENSE/i.test(n)),
    ).toEqual([]);
  });

  test("a missing licence file fails the staging rather than shipping without one", async () => {
    await expect(
      stagePackage({
        connectorDir: fakeConnector(),
        stageDir: join(scratch, "stage"),
        publisher: PUBLISHER,
        build: fakeBuild,
        licenseFile: join(scratch, "no-such-LICENSE"),
      }),
    ).rejects.toThrow(/licence file/);
  });

  test("copies a LICENSE when the connector has one", async () => {
    const connector = fakeConnector();
    writeFileSync(join(connector, "LICENSE"), "AGPL\n");
    const stage = join(scratch, "stage");
    await stagePackage({
      connectorDir: connector,
      stageDir: stage,
      publisher: PUBLISHER,
      build: fakeBuild,
    });
    expect(readFileSync(join(stage, "LICENSE"), "utf8")).toBe("AGPL\n");
  });

  test("the real readwise manifest still has an entrypoint and no publisher block", () => {
    const manifest = readJsonObject(READWISE_MANIFEST);
    expect(manifest["id"]).toBe(ID);
    expect(manifest["entrypoint"]).toBe("dist/server.js");
    expect(manifest["publisher"]).toBeUndefined();
  });
});

/** Registry, key files, package and scores dirs for the two keyed steps, all in the scratch dir. */
function keyedSetup(index: RegistryIndex | undefined) {
  const registry = join(scratch, "registry");
  mkdirSync(registry);
  if (index !== undefined) {
    writeFileSync(join(registry, "index.json"), JSON.stringify(index));
  }
  const keys = join(scratch, "keys");
  mkdirSync(keys);
  writeFileSync(join(keys, "publisher.key"), `${SEED_B64}\n`, { mode: 0o600 });
  writeFileSync(join(keys, "root.key"), `${OTHER_SEED_B64}\n`, { mode: 0o600 });
  const packageDir = join(scratch, "package");
  const scoresDir = join(scratch, "scores");
  mkdirSync(packageDir);
  mkdirSync(scoresDir);
  const packageFile = join(packageDir, "package.tgz");
  const scoresFile = join(scoresDir, "scores.json");
  return {
    registry,
    packageFile,
    scoresFile,
    pack: {
      cli: "/opt/nimbus",
      registryDir: registry,
      publisherKeyFile: join(keys, "publisher.key"),
      publisherId: "nimbus",
      packageFile,
      connectorDir: fakeConnector(),
    },
    add: {
      cli: "/opt/nimbus",
      registryDir: registry,
      rootKeyFile: join(keys, "root.key"),
      packageFile,
      scoresFile,
      packageSha256: sha256Of(PACKED_BYTES),
      connectorDir: fakeConnector(),
    },
  };
}

describe("packForRegistry", () => {
  /** A CLI stand-in: records argv; `pack` writes the file at `--out`, whatever it prints. */
  function packDeps(calls: string[][], stages: string[]): PublishDeps {
    return {
      build: fakeBuild,
      log: () => {},
      run: async (argv) => {
        calls.push(argv);
        const stage = argv[3] ?? "";
        stages.push(stage);
        expect(existsSync(join(stage, "nimbus.extension.json"))).toBe(true);
        if (argv[2] === "pack") writeFileSync(argv[5] ?? "", PACKED_BYTES);
        return 0;
      },
    };
  }

  test("signs, then packs once to the fixed file; no root key anywhere; the stage is removed", async () => {
    const s = keyedSetup(indexWith({}, 7));
    const calls: string[][] = [];
    const stages: string[] = [];
    const result = await packForRegistry(s.pack, packDeps(calls, stages));

    expect(result).toEqual({
      status: "packed",
      id: ID,
      version: "0.2.0",
      sha256: sha256Of(PACKED_BYTES),
    });
    expect(calls).toEqual([
      ["/opt/nimbus", "extension", "sign", stages[0] ?? "", "--key", s.pack.publisherKeyFile],
      ["/opt/nimbus", "extension", "pack", stages[0] ?? "", "--out", s.packageFile],
    ]);
    const argvText = calls.flat().join(" ");
    expect(argvText).not.toContain(SEED_B64);
    expect(argvText).not.toContain(OTHER_SEED_B64);
    expect(argvText).not.toContain("root.key");
    expect(existsSync(stages[0] ?? "")).toBe(false);
  });

  test("the hash is of the bytes on disk, not of anything the CLI printed", async () => {
    const s = keyedSetup(indexWith({}));
    const deps: PublishDeps = {
      ...packDeps([], []),
      run: async (argv) => {
        if (argv[2] === "pack") {
          console.log(`sha256 ${"ab".repeat(32)}`);
          writeFileSync(argv[5] ?? "", "other bytes");
        }
        return 0;
      },
    };
    const result = await packForRegistry(s.pack, deps);
    expect(result.status === "packed" ? result.sha256 : "").toBe(sha256Of("other bytes"));
  });

  test("an already-published version runs nothing", async () => {
    const s = keyedSetup(indexWith({ [ID]: { publisher: PUBLISHER, versions: { "0.2.0": {} } } }));
    const calls: string[][] = [];
    const result = await packForRegistry(s.pack, packDeps(calls, []));
    expect(result).toEqual({ status: "skipped", id: ID, version: "0.2.0" });
    expect(calls).toEqual([]);
  });

  test("a publisher-key mismatch refuses before running anything", async () => {
    const s = keyedSetup(
      indexWith({
        [ID]: { publisher: { id: "nimbus", key: derivePublicKey(OTHER_SEED_B64) }, versions: {} },
      }),
    );
    const calls: string[][] = [];
    await expect(packForRegistry(s.pack, packDeps(calls, []))).rejects.toThrow(/publisher key/);
    expect(calls).toEqual([]);
  });

  test("a publisher-id mismatch refuses before running anything", async () => {
    const s = keyedSetup(
      indexWith({ [ID]: { publisher: { id: "someone", key: PUB_B64 }, versions: {} } }),
    );
    const calls: string[][] = [];
    await expect(packForRegistry(s.pack, packDeps(calls, []))).rejects.toThrow(/publisher id/);
    expect(calls).toEqual([]);
  });

  test("a package already on disk is refused: it is packed once", async () => {
    const s = keyedSetup(indexWith({}));
    writeFileSync(s.packageFile, "earlier");
    const calls: string[][] = [];
    await expect(packForRegistry(s.pack, packDeps(calls, []))).rejects.toThrow(/already exists/);
    expect(calls).toEqual([]);
  });

  test("a missing index fails with the bootstrap instruction", async () => {
    const s = keyedSetup(undefined);
    await expect(packForRegistry(s.pack, packDeps([], []))).rejects.toThrow(
      /nimbus registry maintain init/,
    );
  });

  test("a failing CLI step fails the pack and still cleans the stage", async () => {
    const s = keyedSetup(indexWith({}));
    const stages: string[] = [];
    const deps: PublishDeps = {
      ...packDeps([], []),
      run: async (argv) => {
        stages.push(argv[3] ?? "");
        return 2;
      },
    };
    await expect(packForRegistry(s.pack, deps)).rejects.toThrow(/exited 2/);
    expect(stages).toHaveLength(1);
    expect(existsSync(stages[0] ?? "")).toBe(false);
  });

  test("a pack that wrote no file fails", async () => {
    const s = keyedSetup(indexWith({}));
    const deps: PublishDeps = { ...packDeps([], []), run: async () => 0 };
    await expect(packForRegistry(s.pack, deps)).rejects.toThrow(/package .* does not exist/);
  });
});
