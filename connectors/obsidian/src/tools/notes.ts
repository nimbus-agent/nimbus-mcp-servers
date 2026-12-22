/** Listing a vault's notes and reading one with its frontmatter and title. */

import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { assertRealpathWithinVault, assertWithinVault } from "./vault-paths.ts";
import { DEFAULT_IGNORED_DIR_NAMES, VAULT_MARKER } from "./vaults.ts";

export function listNotesInVault(vaultRoot: string): readonly string[] {
  const out: string[] = [];
  walkNotes(vaultRoot, vaultRoot, out);
  return out;
}

function walkNotes(currentDir: string, vaultRoot: string, out: string[]): void {
  let entries: readonly string[];
  try {
    if (!statSync(currentDir).isDirectory()) return;
    entries = readdirSync(currentDir);
  } catch {
    return;
  }
  if (currentDir !== vaultRoot && entries.includes(VAULT_MARKER)) return;
  for (const e of entries) {
    if (e === VAULT_MARKER || DEFAULT_IGNORED_DIR_NAMES.has(e)) continue;
    const full = join(currentDir, e);
    let isFile = false;
    let isDir = false;
    try {
      // lstat, not stat: stat follows a link, so its isSymbolicLink() is always false and the
      // walk used to list notes through a symlink or junction, out of the vault included.
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      isFile = st.isFile();
      isDir = st.isDirectory();
    } catch {
      continue;
    }
    if (isFile && full.toLowerCase().endsWith(".md")) {
      out.push(relative(vaultRoot, full).replaceAll("\\", "/"));
    } else if (isDir) {
      walkNotes(full, vaultRoot, out);
    }
  }
}

export const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

const H1_RE = /^#\s+(\S.*)$/m;

export function readNote(
  vaultRoot: string,
  relPath: string,
): { title: string; body: string; raw: string } {
  const abs = assertWithinVault(vaultRoot, relPath);
  assertRealpathWithinVault(vaultRoot, abs, relPath);
  const raw = readFileSync(abs, "utf8");
  const m = FRONTMATTER_RE.exec(raw);
  const body = m === null ? raw : raw.slice(m[0].length);
  const h1 = H1_RE.exec(body);
  const title =
    h1?.[1]?.trim() !== undefined && h1[1].trim() !== ""
      ? h1[1].trim()
      : basename(relPath).replace(/\.md$/i, "");
  return { title, body, raw };
}

export function noteIdFor(vaultId: string, relPath: string): string {
  return `obsidian:${vaultId}#${relPath}`;
}
