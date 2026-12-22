/** The command line: modes, fixed paths, and what may not reach a message. */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertOutside,
  type CliIo,
  derivePublicKey,
  fixedLayout,
  type Layout,
  loadIndex,
  type RegistryIndex,
  runCli,
} from "./publish-registry.ts";
import {
  indexWith,
  OTHER_SEED_B64,
  PACKED_BYTES,
  PUB_B64,
  PUBLISHER,
  READWISE,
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

describe("runCli", () => {
  /**
   * scratch/work is the workspace (registry checkout, prebuilt bundle); scratch/tmp stands in for
   * $RUNNER_TEMP (the CLI, the keys, the package, the scores). Every file sits where fixedLayout
   * puts it. The CLI is a stand-in that records argv, writes the packed file for `extension pack`
   * and lands the version in the index for `registry maintain add`.
   */
  function world(index: RegistryIndex | undefined = indexWith({}, 4)) {
    const work = join(scratch, "work");
    const temp = join(scratch, "tmp");
    const paths = fixedLayout(work, temp);
    mkdirSync(paths.registryDir, { recursive: true });
    mkdirSync(join(paths.bundle, ".."), { recursive: true });
    mkdirSync(join(paths.cli, ".."), { recursive: true });
    mkdirSync(join(paths.publisherKeyFile, ".."), { recursive: true });
    if (index !== undefined) {
      writeFileSync(join(paths.registryDir, "index.json"), JSON.stringify(index));
    }
    writeFileSync(paths.bundle, "export {};\n");
    writeFileSync(paths.publisherKeyFile, `${SEED_B64}\n`, { mode: 0o600 });
    writeFileSync(paths.rootKeyFile, `${OTHER_SEED_B64}\n`, { mode: 0o600 });
    writeFileSync(paths.cli, "");
    const out = join(scratch, "github-output");
    writeFileSync(out, "");
    const logs: string[] = [];
    const calls: string[][] = [];
    const io: CliIo = {
      workspace: work,
      tempDir: temp,
      githubOutput: out,
      log: (m) => logs.push(m),
      run: async (argv) => {
        calls.push(argv);
        if (argv[2] === "pack") writeFileSync(argv[5] ?? "", PACKED_BYTES);
        if (argv[1] === "registry") {
          const current = loadIndex(paths.registryDir);
          const next: RegistryIndex = {
            ...current,
            sequence: (current.sequence ?? 0) + 1,
            extensions: {
              ...current.extensions,
              [READWISE.id]: { publisher: PUBLISHER, versions: { [READWISE.version]: {} } },
            },
          };
          writeFileSync(join(paths.registryDir, "index.json"), JSON.stringify(next));
        }
        return 0;
      },
    };
    /** What the keyless job leaves for the publish step: the packed file and its scores. */
    const stageForPublish = (paths_: Layout = paths): void => {
      mkdirSync(join(paths_.packageFile, ".."), { recursive: true });
      mkdirSync(join(paths_.scoresFile, ".."), { recursive: true });
      writeFileSync(paths_.packageFile, PACKED_BYTES);
      writeFileSync(paths_.scoresFile, "{}");
    };
    return {
      work,
      temp,
      paths,
      out,
      logs,
      calls,
      io,
      stageForPublish,
      packArgs: ["--pack", "--publisher-id", "nimbus"],
      publishArgs: ["--publish", "--package-sha256", sha256Of(PACKED_BYTES)],
    };
  }

  const label = `${READWISE.id}@${READWISE.version}`;
  const publishedIndex = () =>
    indexWith({ [READWISE.id]: { publisher: PUBLISHER, versions: { [READWISE.version]: {} } } });

  test("every path is a constant name under one of the two bases", () => {
    const p = fixedLayout(join("W"), join("T"));
    expect(p).toEqual({
      registryDir: join("W", "registry"),
      bundle: join("W", "connectors", "readwise", "dist", "server.js"),
      cli: join("T", "nimbus-cli", process.platform === "win32" ? "nimbus.exe" : "nimbus"),
      publisherKeyFile: join("T", "nimbus-keys", "publisher.key"),
      rootKeyFile: join("T", "nimbus-keys", "root.key"),
      packageDir: join("T", "nimbus-package"),
      packageFile: join("T", "nimbus-package", "package.tgz"),
      scoresDir: join("T", "registry-scores"),
      scoresFile: join("T", "registry-scores", "scores.json"),
    });
  });

  test("argv takes no path: the old path flags are unknown options", async () => {
    const w = world();
    for (const flag of [
      "--registry",
      "--cli",
      "--publisher-key-file",
      "--root-key-file",
      "--prebuilt",
      "--package",
      "--scores",
    ]) {
      await expect(runCli([flag, "x"], w.io)).rejects.toThrow(/Unknown option/);
    }
    expect(w.calls).toHaveLength(0);
  });

  test("--check writes publish=true and logs only the label", async () => {
    const w = world();
    await runCli(["--check"], w.io);
    expect(readFileSync(w.out, "utf8")).toBe(
      `publish=true\nid=${READWISE.id}\nversion=${READWISE.version}\n`,
    );
    expect(w.logs).toEqual([`${label}: not in the registry; publishing.`]);
  });

  test("--check writes publish=false for a published version", async () => {
    const w = world(publishedIndex());
    await runCli(["--check"], w.io);
    expect(readFileSync(w.out, "utf8")).toStartWith("publish=false\n");
    expect(w.logs).toEqual([`${label}: already published.`]);
  });

  test("--check fails clearly when there is no registry checkout", async () => {
    const w = world();
    rmSync(w.paths.registryDir, { recursive: true });
    await expect(runCli(["--check"], w.io)).rejects.toThrow(
      /the registry checkout .* does not exist/,
    );
  });

  describe("the mode flags", () => {
    test("--check, --pack and --publish are mutually exclusive", async () => {
      const w = world();
      for (const modes of [
        ["--check", "--pack"],
        ["--check", "--publish"],
        ["--pack", "--publish"],
        ["--check", "--pack", "--publish"],
      ]) {
        await expect(runCli(modes, w.io)).rejects.toThrow(/mutually exclusive/);
      }
      expect(w.calls).toHaveLength(0);
    });

    test("the old single-step invocation is refused, naming the new flags", async () => {
      const w = world();
      const error = await runCli(["--publisher-id", "nimbus"], w.io).then(
        () => "",
        (e: Error) => e.message,
      );
      expect(error).toContain("--pack");
      expect(error).toContain("--publish");
      expect(w.calls).toHaveLength(0);
      expect(readFileSync(w.out, "utf8")).toBe("");
    });

    test("no mode at all is refused", async () => {
      const w = world();
      await expect(runCli([], w.io)).rejects.toThrow(/--check, --pack or --publish/);
    });

    test("a flag belonging to the other mode is refused", async () => {
      const w = world();
      await expect(
        runCli(["--publish", "--publisher-id", "nimbus", ...w.publishArgs.slice(1)], w.io),
      ).rejects.toThrow(/--publisher-id belongs to --pack/);
      await expect(
        runCli([...w.packArgs, "--package-sha256", sha256Of("x")], w.io),
      ).rejects.toThrow(/--package-sha256 belongs to --publish/);
      expect(w.calls).toHaveLength(0);
    });
  });

  describe("--pack", () => {
    test("signs and packs the prebuilt bundle; reports the hash of the file; no secret leaks", async () => {
      const w = world();
      await runCli(w.packArgs, w.io);
      expect(readFileSync(w.out, "utf8")).toBe(
        `package_sha256=${sha256Of(PACKED_BYTES)}\nid=${READWISE.id}\nversion=${READWISE.version}\npacked=true\n`,
      );
      expect(w.logs).toEqual([`${label}: packed.`]);
      expect(w.calls.map((c) => c.slice(0, 3))).toEqual([
        [realpathSync(w.paths.cli), "extension", "sign"],
        [realpathSync(w.paths.cli), "extension", "pack"],
      ]);
      expect(w.calls[0]?.at(-1)).toBe(realpathSync(w.paths.publisherKeyFile));
      expect(w.calls[1]?.at(-1)).toBe(join(realpathSync(w.paths.packageDir), "package.tgz"));
      const everything = [...w.logs, ...w.calls.flat(), readFileSync(w.out, "utf8")].join("\n");
      for (const secretish of [
        SEED_B64,
        OTHER_SEED_B64,
        PUB_B64,
        derivePublicKey(OTHER_SEED_B64),
      ]) {
        expect(everything).not.toContain(secretish);
      }
      expect(everything).not.toContain(realpathSync(w.paths.rootKeyFile));
    });

    test("needs no root key file", async () => {
      const w = world();
      rmSync(w.paths.rootKeyFile);
      await runCli(w.packArgs, w.io);
      expect(readFileSync(w.out, "utf8")).toContain("packed=true");
    });

    test("an already-published version is a no-op: packed=false and no hash", async () => {
      const w = world(publishedIndex());
      await runCli(w.packArgs, w.io);
      expect(w.calls).toHaveLength(0);
      expect(readFileSync(w.out, "utf8")).toBe(
        `package_sha256=\nid=${READWISE.id}\nversion=${READWISE.version}\npacked=false\n`,
      );
    });

    test("requires a non-empty --publisher-id", async () => {
      const w = world();
      await expect(runCli(["--pack"], w.io)).rejects.toThrow(
        "missing required flag --publisher-id",
      );
      await expect(runCli(["--pack", "--publisher-id", " "], w.io)).rejects.toThrow(
        /--publisher-id/,
      );
    });

    test("refuses to pack without a prebuilt bundle, rather than building", async () => {
      const w = world();
      rmSync(w.paths.bundle);
      await expect(runCli(w.packArgs, w.io)).rejects.toThrow(/prebuilt bundle .*build-extension/);
      expect(w.calls).toHaveLength(0);
    });

    test("refuses a missing publisher key file or CLI before running anything", async () => {
      for (const which of ["publisherKeyFile", "cli"] as const) {
        const w = world();
        rmSync(w.paths[which]);
        await expect(runCli(w.packArgs, w.io)).rejects.toThrow(/does not exist/);
        expect(w.calls).toHaveLength(0);
        rmSync(scratch, { recursive: true, force: true });
        mkdirSync(scratch);
      }
    });

    test("refuses a publisher key file inside the registry, when the temp dir is the workspace", async () => {
      const w = world();
      // The temp base is the registry checkout itself, so the key directory lands inside it.
      const io: CliIo = { ...w.io, tempDir: w.paths.registryDir };
      const inside = fixedLayout(w.work, w.paths.registryDir);
      mkdirSync(join(inside.publisherKeyFile, ".."), { recursive: true });
      mkdirSync(join(inside.cli, ".."), { recursive: true });
      writeFileSync(inside.cli, "");
      writeFileSync(inside.publisherKeyFile, `${SEED_B64}\n`, { mode: 0o600 });
      await expect(runCli(w.packArgs, io)).rejects.toThrow(/is inside the registry/);
      expect(w.calls).toHaveLength(0);
    });

    test.skipIf(process.platform === "win32")(
      "refuses a publisher key file readable by group or others",
      async () => {
        const w = world();
        chmodSync(w.paths.publisherKeyFile, 0o644);
        await expect(runCli(w.packArgs, w.io)).rejects.toThrow(/readable by group or others/);
        expect(w.calls).toHaveLength(0);
      },
    );

    test("refuses a key directory that is a symlink", async () => {
      const w = world();
      const keyDir = join(w.paths.publisherKeyFile, "..");
      const elsewhere = join(scratch, "elsewhere");
      mkdirSync(elsewhere);
      rmSync(keyDir, { recursive: true });
      try {
        symlinkSync(elsewhere, keyDir, "dir");
      } catch {
        return; // Creating symlinks needs a privilege on Windows; the POSIX legs cover this.
      }
      writeFileSync(join(elsewhere, "publisher.key"), `${SEED_B64}\n`, { mode: 0o600 });
      await expect(runCli(w.packArgs, w.io)).rejects.toThrow(/outside/);
      expect(w.calls).toHaveLength(0);
    });

    test("refuses a package already on disk", async () => {
      const w = world();
      w.stageForPublish();
      await expect(runCli(w.packArgs, w.io)).rejects.toThrow(/already exists/);
      expect(w.calls).toHaveLength(0);
    });
  });

  describe("--publish", () => {
    test("adds the package with its scores under the root key; reads no publisher key", async () => {
      const w = world();
      w.stageForPublish();
      rmSync(w.paths.publisherKeyFile);
      await runCli(w.publishArgs, w.io);
      expect(readFileSync(w.out, "utf8")).toBe(
        `published=true\nid=${READWISE.id}\nversion=${READWISE.version}\nsequence=5\n`,
      );
      expect(w.logs).toEqual([`${label}: published.`]);
      expect(w.calls).toEqual([
        [
          realpathSync(w.paths.cli),
          "registry",
          "maintain",
          "add",
          realpathSync(w.paths.registryDir),
          realpathSync(w.paths.packageFile),
          "--scores",
          realpathSync(w.paths.scoresFile),
          "--key",
          realpathSync(w.paths.rootKeyFile),
        ],
      ]);
      const everything = [...w.logs, ...w.calls.flat(), readFileSync(w.out, "utf8")].join("\n");
      for (const secretish of [
        SEED_B64,
        OTHER_SEED_B64,
        PUB_B64,
        derivePublicKey(OTHER_SEED_B64),
      ]) {
        expect(everything).not.toContain(secretish);
      }
    });

    test("an already-published version is a logged no-op", async () => {
      const w = world(publishedIndex());
      w.stageForPublish();
      await runCli(w.publishArgs, w.io);
      expect(w.calls).toHaveLength(0);
      expect(readFileSync(w.out, "utf8")).toStartWith("published=false\n");
    });

    test("requires --package-sha256 of exactly 64 lowercase hex, refused before anything runs", async () => {
      const w = world();
      w.stageForPublish();
      await expect(runCli(["--publish"], w.io)).rejects.toThrow(
        "missing required flag --package-sha256",
      );
      const long = "z".repeat(400);
      for (const bad of [long, sha256Of("x").toUpperCase(), "abc", ""]) {
        const message = await runCli(["--publish", "--package-sha256", bad], w.io).then(
          () => "",
          (e: Error) => e.message,
        );
        expect(message).toMatch(/64 lowercase hex/);
        expect(message).not.toContain(long);
      }
      expect(w.calls).toHaveLength(0);
    });

    test("a swapped package is refused before anything runs", async () => {
      const w = world();
      w.stageForPublish();
      writeFileSync(w.paths.packageFile, "swapped by another job");
      await expect(runCli(w.publishArgs, w.io)).rejects.toThrow(/SHA-256/);
      expect(w.calls).toHaveLength(0);
    });

    test("refuses a missing package, scores, key file or CLI before running anything", async () => {
      for (const which of ["packageFile", "scoresFile", "rootKeyFile", "cli"] as const) {
        const w = world();
        w.stageForPublish();
        rmSync(w.paths[which]);
        await expect(runCli(w.publishArgs, w.io)).rejects.toThrow(/does not exist/);
        expect(w.calls).toHaveLength(0);
        rmSync(scratch, { recursive: true, force: true });
        mkdirSync(scratch);
      }
    });

    test("refuses a root key file inside the registry, when the temp dir is the workspace", async () => {
      const w = world();
      const io: CliIo = { ...w.io, tempDir: w.paths.registryDir };
      const inside = fixedLayout(w.work, w.paths.registryDir);
      mkdirSync(join(inside.rootKeyFile, ".."), { recursive: true });
      mkdirSync(join(inside.cli, ".."), { recursive: true });
      writeFileSync(inside.cli, "");
      writeFileSync(inside.rootKeyFile, `${OTHER_SEED_B64}\n`, { mode: 0o600 });
      w.stageForPublish(inside);
      await expect(runCli(w.publishArgs, io)).rejects.toThrow(/is inside the registry/);
      expect(w.calls).toHaveLength(0);
    });

    test.skipIf(process.platform === "win32")(
      "refuses a root key file readable by group or others",
      async () => {
        const w = world();
        w.stageForPublish();
        chmodSync(w.paths.rootKeyFile, 0o644);
        await expect(runCli(w.publishArgs, w.io)).rejects.toThrow(/readable by group or others/);
        expect(w.calls).toHaveLength(0);
      },
    );
  });

  test("a key or scores file inside the package dir (or a key in the scores dir) is refused", () => {
    const pkg = join(scratch, "pkg");
    const scores = join(scratch, "scores");
    const dirs: Array<[string, string]> = [
      [pkg, "the package directory"],
      [scores, "the scores directory"],
    ];
    expect(() => assertOutside(join(pkg, "root.key"), dirs, "the root key file")).toThrow(
      /inside the package directory/,
    );
    expect(() => assertOutside(join(scores, "root.key"), dirs, "the root key file")).toThrow(
      /inside the scores directory/,
    );
    expect(() =>
      assertOutside(join(pkg, "scores.json"), [[pkg, "the package directory"]], "the scores file"),
    ).toThrow(/inside the package directory/);
    expect(() => assertOutside(join(scratch, "keys", "root.key"), dirs, "the key")).not.toThrow();
  });
});
