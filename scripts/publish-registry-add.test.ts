/** Adding the packed file to the registry with the root key. */

import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  addToRegistry,
  loadIndex,
  type PublishDeps,
  type RegistryIndex,
} from "./publish-registry.ts";
import {
  ID,
  indexWith,
  keyedSetup,
  PACKED_BYTES,
  PUB_B64,
  PUBLISHER,
  scratch,
  sha256Of,
  useScratch,
} from "./publish-registry-fixtures.ts";

useScratch();

describe("addToRegistry", () => {
  /** A CLI stand-in: records argv, and `maintain add` writes the version into the index. */
  function addDeps(registry: string, calls: string[][]): Pick<PublishDeps, "run" | "log"> {
    return {
      log: () => {},
      run: async (argv) => {
        calls.push(argv);
        const current = loadIndex(registry);
        const next: RegistryIndex = {
          ...current,
          sequence: (current.sequence ?? 0) + 1,
          extensions: {
            ...current.extensions,
            [ID]: { publisher: PUBLISHER, versions: { "0.2.0": {} } },
          },
        };
        writeFileSync(join(registry, "index.json"), JSON.stringify(next));
        return 0;
      },
    };
  }

  function ready(index: RegistryIndex | null = indexWith({}, 7)) {
    const s = keyedSetup(index ?? undefined);
    writeFileSync(s.packageFile, PACKED_BYTES);
    writeFileSync(s.scoresFile, "{}");
    return s;
  }

  test("adds the package with its scores under the root key, and nothing else", async () => {
    const s = ready();
    const calls: string[][] = [];
    const result = await addToRegistry(s.add, addDeps(s.registry, calls));
    expect(result).toEqual({ status: "published", id: ID, version: "0.2.0", sequence: 8 });
    expect(calls).toEqual([
      [
        "/opt/nimbus",
        "registry",
        "maintain",
        "add",
        s.registry,
        s.packageFile,
        "--scores",
        s.scoresFile,
        "--key",
        s.add.rootKeyFile,
      ],
    ]);
    expect(calls.flat().join(" ")).not.toContain("publisher.key");
  });

  test("a package whose hash differs from --package-sha256 is refused before anything runs", async () => {
    const s = ready();
    const calls: string[][] = [];
    await expect(
      addToRegistry(
        { ...s.add, packageSha256: sha256Of("a swapped file") },
        addDeps(s.registry, calls),
      ),
    ).rejects.toThrow(/SHA-256/);
    expect(calls).toEqual([]);
  });

  test("a missing scores file is refused before anything runs", async () => {
    const s = ready();
    rmSync(s.scoresFile);
    const calls: string[][] = [];
    await expect(addToRegistry(s.add, addDeps(s.registry, calls))).rejects.toThrow(/scores file/);
    expect(calls).toEqual([]);
  });

  test("a missing package is refused before anything runs", async () => {
    const s = ready();
    rmSync(s.packageFile);
    const calls: string[][] = [];
    await expect(addToRegistry(s.add, addDeps(s.registry, calls))).rejects.toThrow(
      /package .* does not exist/,
    );
    expect(calls).toEqual([]);
  });

  test("a hash that is not 64 lowercase hex is refused, without repeating a long value", async () => {
    const s = ready();
    const calls: string[][] = [];
    const long = "A".repeat(500);
    for (const bad of [long, sha256Of("x").toUpperCase(), sha256Of("x").slice(1), ""]) {
      let message = "";
      try {
        await addToRegistry({ ...s.add, packageSha256: bad }, addDeps(s.registry, calls));
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/64 lowercase hex/);
      expect(message).not.toContain(long);
    }
    expect(calls).toEqual([]);
  });

  test("a root key that does not match the index refuses before running anything", async () => {
    const s = ready({ ...indexWith({}), rootKey: PUB_B64 });
    const calls: string[][] = [];
    await expect(addToRegistry(s.add, addDeps(s.registry, calls))).rejects.toThrow(/root key/);
    expect(calls).toEqual([]);
  });

  test("an already-published version runs nothing", async () => {
    const s = ready(indexWith({ [ID]: { publisher: PUBLISHER, versions: { "0.2.0": {} } } }));
    const calls: string[][] = [];
    const result = await addToRegistry(s.add, addDeps(s.registry, calls));
    expect(result).toEqual({ status: "skipped", id: ID, version: "0.2.0" });
    expect(calls).toEqual([]);
  });

  test("a missing index fails with the bootstrap instruction", async () => {
    const s = ready(null);
    await expect(addToRegistry(s.add, addDeps(s.registry, []))).rejects.toThrow(
      /nimbus registry maintain init/,
    );
  });

  test("a failing add fails the step", async () => {
    const s = ready();
    await expect(addToRegistry(s.add, { log: () => {}, run: async () => 3 })).rejects.toThrow(
      /exited 3/,
    );
  });

  test("an add that does not land the version in the index fails", async () => {
    const s = ready();
    await expect(addToRegistry(s.add, { log: () => {}, run: async () => 0 })).rejects.toThrow(
      /not in index.json/,
    );
  });

  test("a publisher key file is never needed or read", async () => {
    const s = ready();
    rmSync(join(scratch, "keys", "publisher.key"));
    const result = await addToRegistry(s.add, addDeps(s.registry, []));
    expect(result.status).toBe("published");
  });
});
