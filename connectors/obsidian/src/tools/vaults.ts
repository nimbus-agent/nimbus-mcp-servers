/** Discovering the configured vaults and finding one by id or path. */

import { createHash } from "node:crypto";
import { lstatSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { stripTrailingSlashes } from "./vault-paths.ts";

export const VAULT_MARKER = ".obsidian";

export const DEFAULT_IGNORED_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "target",
  ".next",
  "out",
  "vendor",
  ".cache",
]);

function vaultIdFromAbsolutePath(absolutePath: string): string {
  return createHash("sha256").update(absolutePath).digest("hex").slice(0, 12);
}

export function loadVaultPaths(): readonly string[] {
  const raw = requireProcessEnv("OBSIDIAN_VAULT_PATHS_JSON");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("OBSIDIAN_VAULT_PATHS_JSON is not valid JSON");
  }
  if (!Array.isArray(parsed) || parsed.some((p) => typeof p !== "string")) {
    throw new Error("OBSIDIAN_VAULT_PATHS_JSON must be a JSON array of strings");
  }
  return parsed as string[];
}

export type VaultEntry = { id: string; root: string; name: string };

export interface VaultDiscovery {
  readonly vaults: readonly VaultEntry[];
  /**
   * One line for each configured entry that gave no vault, or one for an empty list. An entry is
   * named by its position and never by its path: a vault root is not repeated to a caller.
   */
  readonly problems: readonly string[];
}

export function discoverVaultsAndProblems(roots: readonly string[]): VaultDiscovery {
  const vaults: VaultEntry[] = [];
  const problems: string[] = roots.length === 0 ? ["the list is empty"] : [];
  roots.forEach((root, i) => {
    const found: VaultEntry[] = [];
    walkForVaults(root, found);
    vaults.push(...found);
    if (found.length === 0) {
      problems.push(`entry ${String(i + 1)} ${whyNoVault(root)}`);
    }
  });
  return { vaults, problems };
}

function whyNoVault(root: string): string {
  let isFolder: boolean;
  try {
    isFolder = statSync(root).isDirectory();
  } catch {
    return "is not a folder that exists";
  }
  return isFolder
    ? `holds no vault (no folder under it has a ${VAULT_MARKER} folder)`
    : "is a file, not a folder";
}

/**
 * Refuses when discovery found no vault at all, saying why. Without it a listing over no vault is
 * an empty list, which reads as "the vault has no notes" when the configured folder is simply not
 * there.
 */
export function requireSomeVault(discovery: VaultDiscovery): void {
  if (discovery.vaults.length > 0) return;
  throw new Error(
    `No Obsidian vault was found from OBSIDIAN_VAULT_PATHS_JSON: ${discovery.problems.join("; ")}`,
  );
}

function walkForVaults(dir: string, out: VaultEntry[]): void {
  let entries: readonly string[];
  try {
    if (!statSync(dir).isDirectory()) return;
    entries = readdirSync(dir);
  } catch {
    return;
  }
  if (entries.includes(VAULT_MARKER)) {
    out.push({
      id: vaultIdFromAbsolutePath(dir),
      root: dir,
      name: basename(stripTrailingSlashes(dir)),
    });
  }
  for (const e of entries) {
    if (e === VAULT_MARKER || DEFAULT_IGNORED_DIR_NAMES.has(e)) continue;
    const sub = join(dir, e);
    let isDir = false;
    try {
      // lstat, not stat: stat follows a link, so its isSymbolicLink() was always false and
      // discovery used to find a vault through a symlink or junction outside the configured root.
      // Every link below a root is skipped, so a discovered vault is physically under its root.
      const st = lstatSync(sub);
      isDir = st.isDirectory() && !st.isSymbolicLink();
    } catch {
      continue;
    }
    if (isDir) walkForVaults(sub, out);
  }
}

export const VAULT_NOT_FOUND = "Vault not found in OBSIDIAN_VAULT_PATHS_JSON discovery";

/** `text` as it stands between the quotes of a JSON string. */
function insideJsonString(text: string): string {
  return JSON.stringify(text).slice(1, -1);
}

/**
 * `message` with each vault's folder written as the vault's name. What the runtime says of a file
 * holds its full path, as it is or as a JSON string, and a vault root is not repeated to a caller.
 */
export function withoutVaultRoots(message: string, vaults: readonly VaultEntry[]): string {
  // The longest root first: a vault inside another is told by its own name.
  const longestFirst = vaults
    .map((v) => ({ root: resolve(v.root), name: v.name }))
    .sort((a, b) => b.root.length - a.root.length);
  let out = message;
  for (const { root, name } of longestFirst) {
    out = out
      .replaceAll(root, () => name)
      .replaceAll(insideJsonString(root), () => insideJsonString(name));
  }
  return out;
}

/** The configured vaults as the `vault` / `vault_id` arguments name them: by id, never by path. */
export function configuredVaultIds(vaults: readonly VaultEntry[]): string {
  return vaults.length === 0 ? "none" : vaults.map((v) => `${v.id} (${v.name})`).join(", ");
}

/**
 * The vault a `vault` / `vault_id` argument names, or an error listing the configured vault ids
 * (what the argument accepts) so the caller can correct itself. Never a vault root path.
 */
export function requireVault(
  vaults: readonly VaultEntry[],
  needle: string,
  message: string,
): VaultEntry {
  const found = findVaultByIdOrPathPrefix(vaults, needle);
  if (found !== undefined) return found;
  throw new Error(`${message}. Configured vault ids: ${configuredVaultIds(vaults)}`);
}

function findVaultByIdOrPathPrefix(
  vaults: readonly VaultEntry[],
  needle: string,
): VaultEntry | undefined {
  return vaults.find((v) => v.id === needle || v.root === needle);
}
