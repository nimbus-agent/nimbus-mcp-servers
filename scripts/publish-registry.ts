/**
 * Sign the Readwise extension and add it to the official Nimbus extension registry, in two keyed
 * steps with a keyless one between them. Run by `.github/workflows/registry-publish.yml` on every
 * connectors release; runnable by hand:
 *
 *   bun scripts/publish-registry.ts --check
 *   bun scripts/publish-registry.ts --pack --publisher-id <id>
 *   bun scripts/publish-registry.ts --publish --package-sha256 <64 lowercase hex>
 *
 * `--pack` holds the PUBLISHER key only: it stages the package (with its `evals/`), signs it and
 * packs it ONCE with `nimbus extension pack`, so the bytes a keyless job scores are the bytes that
 * were signed. `--publish` holds the ROOT key only: it checks the packed file against the SHA-256
 * the pack step reported, then runs `nimbus registry maintain add` with the scores file. The two
 * never run in one process, and the old single-step invocation is refused.
 *
 * It takes NO path from argv. Every file it touches sits at a fixed place under a base it
 * determines itself — the working directory (the repository root) or the temp directory
 * (`$RUNNER_TEMP`, else the OS temp dir) — see {@link fixedLayout}:
 *
 *   <workspace>/registry/                              a checkout of the registry (`gh-pages`)
 *   <workspace>/connectors/readwise/dist/server.js     the bundle, built beforehand
 *   <temp>/nimbus-cli/nimbus[.exe]                     the Nimbus CLI (pinned, hash-checked by CI)
 *   <temp>/nimbus-keys/publisher.key                   the publisher's Ed25519 seed, base64
 *   <temp>/nimbus-keys/root.key                        the registry root's Ed25519 seed, base64
 *   <temp>/nimbus-package/package.tgz                  the packed, signed package
 *   <temp>/registry-scores/scores.json                 the scores for that package
 *
 * `--check` needs no key: it reads the registry's `index.json` and the Readwise manifest, and says
 * whether there is anything to publish (`publish=true|false` in `GITHUB_OUTPUT`). `--pack` writes
 * `package_sha256`, `id`, `version` and `packed=true|false` (false on an already-published no-op);
 * `--publish` writes `published`, `id`, `version` and `sequence`. Neither builds: the bundle is
 * built in its own step, before the keys exist.
 *
 * Each path must exist as the expected kind and must not be a symlink. The key files must be
 * readable by their owner only on POSIX, and never inside the registry, the package dir or the
 * scores dir — a key in the workspace is one `git add -A` away from being published.
 *
 * It publishes only when the version in `connectors/readwise/nimbus.extension.json` is not yet in
 * the registry's `index.json`; any other release is a no-op. It never bootstraps a registry —
 * `nimbus registry maintain init` mints a fresh root key, which is the owner's job, once.
 *
 * Keys travel only as FILE PATHS. Nothing read from a key file, or derived from one — not even the
 * public key — reaches argv, a log line or an error message. When `GITHUB_OUTPUT` is set, the
 * outcome is written there for the next step.
 *
 * This file is repo tooling, not shipped code, so it is outside the spawn chokepoint's scope and
 * starts the CLI with `Bun.spawn` and an argv array — never a shell.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { checkedPath, lstatOrNull } from "./publish-registry/files.ts";
import { addToRegistry, packForRegistry } from "./publish-registry/keyed-steps.ts";
import { assertSha256Hex } from "./publish-registry/keys.ts";
import { assertOutside, fixedLayout, LAYOUT } from "./publish-registry/layout.ts";
import { checkPublish, manifestIdVersion, READWISE_DIR } from "./publish-registry/staging.ts";

export { checkedPath, isInside, type PathKind } from "./publish-registry/files.ts";
export {
  type AddOptions,
  addToRegistry,
  type PackOptions,
  type PackResult,
  type PublishDeps,
  type PublishResult,
  packForRegistry,
} from "./publish-registry/keyed-steps.ts";
export { assertSha256Hex, decodeSeed, derivePublicKey } from "./publish-registry/keys.ts";
export { assertOutside, fixedLayout, LAYOUT, type Layout } from "./publish-registry/layout.ts";
export {
  loadIndex,
  type Plan,
  type Publisher,
  planPublish,
  type RegistryEntry,
  type RegistryIndex,
} from "./publish-registry/registry-index.ts";
export {
  type CheckResult,
  checkPublish,
  READWISE_DIR,
  ROOT_LICENSE,
  stageManifest,
  stagePackage,
} from "./publish-registry/staging.ts";

// ---------------------------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------------------------

export interface CliIo {
  /** The repository root; the script uses `process.cwd()`. */
  workspace: string;
  /** Where the CLI and the keys live; the script uses `$RUNNER_TEMP`, else the OS temp dir. */
  tempDir: string;
  /** Where to append step outputs (`$GITHUB_OUTPUT`), if anywhere. */
  githubOutput?: string | undefined;
  log(message: string): void;
  run(argv: string[]): Promise<number>;
}

function writeOutputs(file: string | undefined, lines: string[]): void {
  if (file === undefined || file === "") return;
  appendFileSync(file, `${lines.join("\n")}\n`, "utf8");
}

/** Resolve `dir` under `tempDir`, creating it first when it is absent. */
function tempSubdir(dir: string, io: CliIo, what: string): string {
  if (lstatOrNull(dir) === null) mkdirSync(dir, { recursive: true });
  return checkedPath(dir, { cwd: io.tempDir, kind: "directory", what, base: io.tempDir });
}

/** Validate the flag combination before anything is read. Returns the mode. */
function parseMode(argv: string[]): {
  mode: "check" | "pack" | "publish";
  publisherId?: string;
  packageSha256?: string;
} {
  const { values } = parseArgs({
    args: argv,
    options: {
      check: { type: "boolean" },
      pack: { type: "boolean" },
      publish: { type: "boolean" },
      "publisher-id": { type: "string" },
      "package-sha256": { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const chosen = (["check", "pack", "publish"] as const).filter((m) => values[m] === true);
  if (chosen.length > 1) throw new Error("--check, --pack and --publish are mutually exclusive");
  const mode = chosen[0];
  if (mode === undefined) {
    throw new Error(
      values["publisher-id"] === undefined
        ? "choose one of --check, --pack or --publish"
        : "signing and adding in one step is no longer supported: run `--pack --publisher-id <id>` " +
            "(publisher key), then `--publish --package-sha256 <hex>` (root key)",
    );
  }
  const publisherId = values["publisher-id"];
  const packageSha256 = values["package-sha256"];
  if (publisherId !== undefined && mode !== "pack") {
    throw new Error("--publisher-id belongs to --pack only");
  }
  if (packageSha256 !== undefined && mode !== "publish") {
    throw new Error("--package-sha256 belongs to --publish only");
  }
  if (mode === "publish") {
    if (packageSha256 === undefined) throw new Error("missing required flag --package-sha256");
    assertSha256Hex(packageSha256);
  }
  if (mode === "pack" && (publisherId === undefined || publisherId.trim() === "")) {
    throw new Error("missing required flag --publisher-id");
  }
  return {
    mode,
    ...(publisherId === undefined ? {} : { publisherId }),
    ...(packageSha256 === undefined ? {} : { packageSha256 }),
  };
}

/**
 * Run the script with `argv` (no program name). Argv carries only the mode, the publisher id and
 * the package hash; every path comes from {@link fixedLayout} and is checked before anything reads
 * it.
 */
export async function runCli(argv: string[], io: CliIo): Promise<void> {
  const { mode, publisherId, packageSha256 } = parseMode(argv);
  // The label comes from the repository manifest alone, so a log line built from it cannot carry
  // anything read from a key file.
  const { id, version } = manifestIdVersion(READWISE_DIR);
  const label = `${id}@${version}`;
  const paths = fixedLayout(io.workspace, io.tempDir);
  const registryDir = checkedPath(paths.registryDir, {
    cwd: io.workspace,
    kind: "directory",
    what: "the registry checkout",
    base: io.workspace,
  });

  if (mode === "check") {
    const { publish } = checkPublish(registryDir);
    io.log(publish ? `${label}: not in the registry; publishing.` : `${label}: already published.`);
    writeOutputs(io.githubOutput, [`publish=${publish}`, `id=${id}`, `version=${version}`]);
    return;
  }

  const inTemp = (file: string, what: string): string =>
    checkedPath(file, { cwd: io.tempDir, kind: "file", what, base: io.tempDir });
  const cli = inTemp(paths.cli, "the Nimbus CLI");

  if (mode === "pack") {
    const bundle = checkedPath(paths.bundle, {
      cwd: io.workspace,
      kind: "file",
      what: "the prebuilt bundle (run `bun connectors/readwise/scripts/build-extension.ts` first)",
      base: io.workspace,
    });
    const publisherKeyFile = inTemp(paths.publisherKeyFile, "the publisher key file");
    const packageDir = tempSubdir(paths.packageDir, io, "the package directory");
    const scoresDir = tempSubdir(paths.scoresDir, io, "the scores directory");
    assertOutside(
      publisherKeyFile,
      [
        [registryDir, "the registry"],
        [packageDir, "the package directory"],
        [scoresDir, "the scores directory"],
      ],
      "the publisher key file",
    );
    const result = await packForRegistry(
      {
        cli,
        registryDir,
        publisherKeyFile,
        publisherId: publisherId ?? "",
        packageFile: join(packageDir, LAYOUT.packageFile),
      },
      // The bundle was built before the keys existed; this process only copies it.
      { build: (outFile) => copyFile(bundle, outFile), run: io.run, log: io.log },
    );
    const packed = result.status === "packed";
    if (packed) io.log(`${label}: packed.`);
    writeOutputs(io.githubOutput, [
      `package_sha256=${packed ? result.sha256 : ""}`,
      `id=${id}`,
      `version=${version}`,
      `packed=${packed}`,
    ]);
    return;
  }

  // --publish: the root key only; no publisher key file is read.
  const rootKeyFile = inTemp(paths.rootKeyFile, "the root key file");
  const packageFile = inTemp(paths.packageFile, "the package");
  const scoresFile = inTemp(paths.scoresFile, "the scores file");
  const packageDir = dirname(packageFile);
  const scoresDir = dirname(scoresFile);
  assertOutside(
    rootKeyFile,
    [
      [registryDir, "the registry"],
      [packageDir, "the package directory"],
      [scoresDir, "the scores directory"],
    ],
    "the root key file",
  );
  assertOutside(scoresFile, [[packageDir, "the package directory"]], "the scores file");
  const result = await addToRegistry(
    { cli, registryDir, rootKeyFile, packageFile, scoresFile, packageSha256: packageSha256 ?? "" },
    { run: io.run, log: io.log },
  );
  const published = result.status === "published";
  if (published) io.log(`${label}: published.`);
  writeOutputs(io.githubOutput, [
    `published=${published}`,
    `id=${id}`,
    `version=${version}`,
    `sequence=${published ? result.sequence : ""}`,
  ]);
}

if (import.meta.main) {
  try {
    await runCli(process.argv.slice(2), {
      workspace: process.cwd(),
      tempDir: process.env["RUNNER_TEMP"] || tmpdir(),
      githubOutput: process.env["GITHUB_OUTPUT"],
      log: (message) => console.log(message),
      run: (argv) =>
        Bun.spawn(argv, { stdin: "ignore", stdout: "inherit", stderr: "inherit" }).exited,
    });
  } catch (e) {
    console.error(`::error::${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
