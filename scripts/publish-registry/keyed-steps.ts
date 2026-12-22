/** The two keyed steps: pack and sign with the publisher key, add with the root key. */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lstatOrNull, sha256OfFile } from "./files.ts";
import { assertSha256Hex, derivePublicKey, readSeedFile } from "./keys.ts";
import { loadIndex, type Publisher, planPublish } from "./registry-index.ts";
import { manifestIdVersion, READWISE_DIR, stagePackage } from "./staging.ts";

export type PublishResult =
  | { status: "skipped"; id: string; version: string }
  | { status: "published"; id: string; version: string; sequence: number };

export type PackResult =
  | { status: "skipped"; id: string; version: string }
  | { status: "packed"; id: string; version: string; sha256: string };

/** The publisher-key step: stage, sign, pack. Holds no root key. */
export interface PackOptions {
  cli: string;
  registryDir: string;
  publisherKeyFile: string;
  publisherId: string;
  /** Where `nimbus extension pack` writes the `.tgz`; it must not exist yet. */
  packageFile: string;
  connectorDir?: string;
}

/** The root-key step: check the package hash, then add to the registry with scores. */
export interface AddOptions {
  cli: string;
  registryDir: string;
  rootKeyFile: string;
  packageFile: string;
  scoresFile: string;
  /** 64 lowercase hex: the SHA-256 the pack step reported. */
  packageSha256: string;
  connectorDir?: string;
}

export interface PublishDeps {
  /** Bundle the extension into one file at `outFile`. */
  build(outFile: string): Promise<void>;
  /** Run `argv` with no shell; resolve to its exit code. */
  run(argv: string[]): Promise<number>;
  log(message: string): void;
}

async function runStep(run: PublishDeps["run"], argv: string[]): Promise<void> {
  const code = await run(argv);
  if (code !== 0) {
    throw new Error(`\`nimbus ${argv.slice(1, 4).join(" ")}\` exited ${code}`);
  }
}

/**
 * Stage the package (with `evals/`), sign it with the publisher key and pack it once. Needs no
 * root key. An already-published version is a no-op that runs nothing.
 */
export async function packForRegistry(
  options: PackOptions,
  deps: PublishDeps,
): Promise<PackResult> {
  const connectorDir = options.connectorDir ?? READWISE_DIR;
  const { id, version } = manifestIdVersion(connectorDir);
  if (options.publisherId.trim() === "") throw new Error("the publisher id is empty");

  const publisher: Publisher = {
    id: options.publisherId,
    key: derivePublicKey(readSeedFile(options.publisherKeyFile, "publisher key")),
  };
  const plan = planPublish(loadIndex(options.registryDir), id, version, publisher);
  if (plan.action === "refuse") {
    throw new Error(`refusing to publish ${id}@${version}: ${plan.reason}`);
  }
  if (plan.action === "skip") {
    deps.log(plan.reason);
    return { status: "skipped", id, version };
  }
  if (lstatOrNull(options.packageFile) !== null) {
    throw new Error(`${options.packageFile} already exists; a package is packed once`);
  }

  const stageDir = mkdtempSync(join(tmpdir(), "nimbus-extension-stage-"));
  try {
    await stagePackage({ connectorDir, stageDir, publisher, build: deps.build });
    // Sequential, and in this order: `pack` packs the signature `sign` writes.
    await runStep(deps.run, [
      options.cli,
      "extension",
      "sign",
      stageDir,
      "--key",
      options.publisherKeyFile,
    ]);
    await runStep(deps.run, [
      options.cli,
      "extension",
      "pack",
      stageDir,
      "--out",
      options.packageFile,
    ]);
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
  // Hashed from the bytes on disk, never from what the CLI printed.
  return {
    status: "packed",
    id,
    version,
    sha256: sha256OfFile(options.packageFile, "the package"),
  };
}

/**
 * Check the packed file against the hash the pack step reported, then add it to the registry with
 * its scores under the root key. Reads no publisher key.
 */
export async function addToRegistry(
  options: AddOptions,
  deps: Pick<PublishDeps, "run" | "log">,
): Promise<PublishResult> {
  const connectorDir = options.connectorDir ?? READWISE_DIR;
  const { id, version } = manifestIdVersion(connectorDir);
  assertSha256Hex(options.packageSha256);

  const rootKey = derivePublicKey(readSeedFile(options.rootKeyFile, "root key"));
  const index = loadIndex(options.registryDir);
  if (index.rootKey !== undefined && index.rootKey !== rootKey) {
    throw new Error(
      `the root key supplied does not match the registry's rootKey (${index.rootKey})`,
    );
  }
  if (Object.hasOwn(index.extensions[id]?.versions ?? {}, version)) {
    deps.log(`${id}@${version} is already published; nothing to do.`);
    return { status: "skipped", id, version };
  }

  const actual = sha256OfFile(options.packageFile, "the package");
  if (actual !== options.packageSha256) {
    throw new Error(
      `the package's SHA-256 (${actual}) is not the one the pack step reported; refusing to add it`,
    );
  }
  const scores = lstatOrNull(options.scoresFile);
  if (scores === null || scores.isSymbolicLink() || !scores.isFile()) {
    throw new Error(`the scores file ${options.scoresFile} is missing; refusing to add without it`);
  }

  await runStep(deps.run, [
    options.cli,
    "registry",
    "maintain",
    "add",
    options.registryDir,
    options.packageFile,
    "--scores",
    options.scoresFile,
    "--key",
    options.rootKeyFile,
  ]);

  const after = loadIndex(options.registryDir);
  if (!Object.hasOwn(after.extensions[id]?.versions ?? {}, version)) {
    throw new Error(`the CLI reported success but ${id}@${version} is not in index.json`);
  }
  return { status: "published", id, version, sequence: after.sequence ?? 0 };
}
