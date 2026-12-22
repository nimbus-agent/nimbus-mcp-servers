/** The registry's index.json, and whether it already has what would be published. */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lstatOrNull } from "./files.ts";

export interface Publisher {
  id: string;
  key: string;
}

export interface RegistryEntry {
  publisher?: Partial<Publisher>;
  versions?: Record<string, unknown>;
}

export interface RegistryIndex {
  rootKey?: string;
  sequence?: number;
  extensions: Record<string, RegistryEntry>;
}

export type Plan = { action: "publish" } | { action: "skip" | "refuse"; reason: string };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------------------------
// Registry index
// ---------------------------------------------------------------------------------------------

function parsePublisher(value: unknown): Partial<Publisher> | undefined {
  if (!isRecord(value)) return undefined;
  const p: Partial<Publisher> = {};
  if (typeof value["id"] === "string") p.id = value["id"];
  if (typeof value["key"] === "string") p.key = value["key"];
  return p;
}

function parseEntry(entry: Record<string, unknown>): RegistryEntry {
  const out: RegistryEntry = {};
  const publisher = parsePublisher(entry["publisher"]);
  if (publisher !== undefined) out.publisher = publisher;
  if (isRecord(entry["versions"])) out.versions = entry["versions"];
  return out;
}

/** Read `<registryDir>/index.json`. A missing one is the owner's to bootstrap, never CI's. */
export function loadIndex(registryDir: string): RegistryIndex {
  const file = join(registryDir, "index.json");
  const stats = lstatOrNull(file);
  if (stats === null) {
    throw new Error(
      `${file} does not exist. The registry has not been bootstrapped: the owner runs ` +
        "`nimbus registry maintain init <dir> --key <root-key>` once and pushes the result as the " +
        "gh-pages branch (docs/publishing.md). CI never bootstraps — init mints a fresh root key.",
    );
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`${file} is not a regular file`);
  }
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isRecord(parsed) || !isRecord(parsed["extensions"])) {
    throw new Error(`${file} has no "extensions" map; it is not a Nimbus registry index`);
  }
  const extensions: Record<string, RegistryEntry> = {};
  for (const [id, entry] of Object.entries(parsed["extensions"])) {
    if (isRecord(entry)) extensions[id] = parseEntry(entry);
  }
  const index: RegistryIndex = { extensions };
  if (typeof parsed["rootKey"] === "string") index.rootKey = parsed["rootKey"];
  if (typeof parsed["sequence"] === "number") index.sequence = parsed["sequence"];
  return index;
}

/**
 * Whether `id@version` should be published under `publisher`. A refusal names what the REGISTRY
 * records, never the key supplied: nothing derived from a key file is printed.
 */
export function planPublish(
  index: RegistryIndex,
  id: string,
  version: string,
  publisher: Publisher,
): Plan {
  const entry = index.extensions[id];
  if (entry === undefined) return { action: "publish" };
  const known = entry.publisher;
  if (known?.key !== undefined && known.key !== publisher.key) {
    return {
      action: "refuse",
      reason:
        `the publisher key supplied does not match the one the registry records for ${id} ` +
        `(${known.key}). A publisher key can never change for an id — installs pin it. Supply ` +
        "the original publisher seed.",
    };
  }
  if (known?.id !== undefined && known.id !== publisher.id) {
    return {
      action: "refuse",
      reason: `the registry records publisher id "${known.id}" for ${id}, not "${publisher.id}".`,
    };
  }
  if (entry.versions !== undefined && Object.hasOwn(entry.versions, version)) {
    return { action: "skip", reason: `${id}@${version} is already published; nothing to do.` };
  }
  return { action: "publish" };
}
