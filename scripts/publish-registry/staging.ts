/** The Readwise package: its manifest, its staged files, and the keyless publish decision. */

import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { lstatOrNull } from "./files.ts";
import { isRecord, loadIndex, type Publisher } from "./registry-index.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..", "..");
export const READWISE_DIR = join(ROOT, "connectors", "readwise");

// ---------------------------------------------------------------------------------------------
// Staging
// ---------------------------------------------------------------------------------------------

/**
 * The manifest as it ships in the package: the repo manifest plus the publisher block and the
 * `entry` shim. Returns a new object; the input is not touched.
 *
 * COMPATIBILITY SHIM — `entry`: older Nimbus CLIs read only `entry` and otherwise fall
 * back to `dist/index.js`; `entrypoint` support (registry-format `parseEntry`) landed on Nimbus
 * main after it. The gateway reads `entry` first, so setting both to the same value changes
 * nothing for it. Remove once the pinned CLI is a release containing that support.
 */
export function stageManifest(
  manifest: Record<string, unknown>,
  publisher: Publisher,
): Record<string, unknown> {
  const entrypoint = manifest["entrypoint"];
  if (typeof entrypoint !== "string" || entrypoint === "") {
    throw new TypeError("the extension manifest has no `entrypoint`");
  }
  if (manifest["entry"] !== undefined && manifest["entry"] !== entrypoint) {
    throw new Error("the extension manifest's `entry` differs from its `entrypoint`");
  }
  return { ...manifest, entry: entrypoint, publisher: { id: publisher.id, key: publisher.key } };
}

function readManifest(connectorDir: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(
    readFileSync(join(connectorDir, "nimbus.extension.json"), "utf8"),
  );
  if (!isRecord(parsed)) throw new TypeError("nimbus.extension.json is not a JSON object");
  return parsed;
}

export function manifestIdVersion(connectorDir: string): { id: string; version: string } {
  const manifest = readManifest(connectorDir);
  const id = manifest["id"];
  const version = manifest["version"];
  if (typeof id !== "string" || typeof version !== "string") {
    throw new TypeError("nimbus.extension.json needs a string `id` and `version`");
  }
  return { id, version };
}

/** The repository's AGPL-3.0 licence text. */
export const ROOT_LICENSE = join(ROOT, "LICENSE");

/** Copy `<connectorDir>/evals/` into the stage, byte for byte. A symlink inside it is refused. */
function copyEvals(connectorDir: string, stageDir: string): void {
  const from = join(connectorDir, "evals");
  const stats = lstatOrNull(from);
  if (stats === null) return;
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(`${from} is not a regular directory`);
  }
  const refuseLinks = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const entry = join(dir, name);
      const st = lstatSync(entry);
      if (st.isSymbolicLink()) throw new Error(`${entry} is a symlink`);
      if (st.isDirectory()) refuseLinks(entry);
    }
  };
  refuseLinks(from);
  cpSync(from, join(stageDir, "evals"), { recursive: true });
}

/**
 * Lay out the package in `stageDir`: the staged manifest, `dist/`, the connector's README, its
 * `evals/` when it has one, and a LICENSE. The AGPL requires the licence text to travel with the
 * code, so a connector without a LICENSE of its own ships the repository's (`licenseFile`,
 * default {@link ROOT_LICENSE}).
 */
export async function stagePackage(args: {
  connectorDir: string;
  stageDir: string;
  publisher: Publisher;
  build: (outFile: string) => Promise<void>;
  licenseFile?: string;
}): Promise<Record<string, unknown>> {
  const { connectorDir, stageDir, publisher, build } = args;
  mkdirSync(join(stageDir, "dist"), { recursive: true });
  await build(join(stageDir, "dist", "server.js"));
  let hasLicense = false;
  for (const name of readdirSync(connectorDir)) {
    if (/^(?:README|LICENSE)(?:\.|$)/i.test(name)) {
      copyFileSync(join(connectorDir, name), join(stageDir, name));
      if (/^LICENSE/i.test(name)) hasLicense = true;
    }
  }
  copyEvals(connectorDir, stageDir);
  if (!hasLicense) {
    const licenseFile = args.licenseFile ?? ROOT_LICENSE;
    if (!existsSync(licenseFile)) {
      throw new Error(`licence file ${licenseFile} does not exist; the package must carry one`);
    }
    copyFileSync(licenseFile, join(stageDir, "LICENSE"));
  }
  const staged = stageManifest(readManifest(connectorDir), publisher);
  // UTF-8 explicitly: the manifest carries non-ASCII text.
  writeFileSync(
    join(stageDir, "nimbus.extension.json"),
    `${JSON.stringify(staged, null, 2)}\n`,
    "utf8",
  );
  return staged;
}

// ---------------------------------------------------------------------------------------------
// Check and publish
// ---------------------------------------------------------------------------------------------

export interface CheckResult {
  publish: boolean;
  id: string;
  version: string;
  reason: string;
}

/**
 * Whether the connector's manifest version is missing from the registry — the keyless decision CI
 * makes before asking for the signing environment. A missing `index.json` throws, as in a publish.
 * The publish itself re-decides under the registry lock, with the key checks this cannot make.
 */
export function checkPublish(
  registryDir: string,
  connectorDir: string = READWISE_DIR,
): CheckResult {
  const { id, version } = manifestIdVersion(connectorDir);
  const index = loadIndex(registryDir);
  const published = Object.hasOwn(index.extensions[id]?.versions ?? {}, version);
  return {
    publish: !published,
    id,
    version,
    reason: published
      ? `${id}@${version} is already published; nothing to do.`
      : `${id}@${version} is not in the registry; it will be published.`,
  };
}
