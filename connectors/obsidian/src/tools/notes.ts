/** Listing a vault's notes and reading one with its frontmatter and title. */

import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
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

/** `rel` with forward slashes, as the walk spells a note's path. */
function slashed(rel: string): string {
  return rel.replaceAll("\\", "/");
}

/**
 * Whether the walk could list `rel` (forward slashes, relative to the vault): a `.md` file with no
 * part of its path in the vault's settings folder or an ignored folder. The settings folder is
 * matched whatever its case, since most filesystems open `.OBSIDIAN` as `.obsidian`.
 */
function isListableNotePath(rel: string): boolean {
  if (!rel.toLowerCase().endsWith(".md")) return false;
  return !rel
    .split("/")
    .some((part) => part.toLowerCase() === VAULT_MARKER || DEFAULT_IGNORED_DIR_NAMES.has(part));
}

/** The codes of "there is no such note": nothing there, a folder there, or a file on the way. */
const NOT_FOUND_CODES: ReadonlySet<string> = new Set(["ENOENT", "EISDIR", "ENOTDIR"]);

function isNotFound(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && NOT_FOUND_CODES.has(code);
}

/**
 * The note `obsidian_get` was asked for by a path the caller wrote. Reads what `obsidian_list`
 * could list and nothing else in the vault: not another kind of file, and nothing under
 * `.obsidian`, where sync and publishing plugins keep their tokens. The check is made on the path
 * as asked and again on the place it really names, so no other spelling of the settings folder
 * (a link inside the vault, a trailing dot on Windows) gets past it.
 *
 * `relPath` in the result uses forward slashes, so the note has the one id it is listed under.
 * A note that is not there is "Note not found", never the runtime's message with its full path.
 */
export function readRequestedNote(
  vaultRoot: string,
  requested: string,
): { relPath: string; title: string; body: string } {
  const root = resolve(vaultRoot);
  const abs = assertWithinVault(root, requested);
  const relPath = slashed(relative(root, abs));
  if (!isListableNotePath(relPath)) {
    throw new Error(`Not a note in this vault: ${requested}`);
  }
  assertRealpathWithinVault(root, abs, requested);
  let real: string;
  try {
    real = realpathSync.native(abs);
  } catch (err) {
    if (isNotFound(err)) throw new Error(`Note not found: ${requested}`);
    throw err;
  }
  if (!isListableNotePath(slashed(relative(realpathSync.native(root), real)))) {
    throw new Error(`Not a note in this vault: ${requested}`);
  }
  try {
    const { title, body } = readNote(root, relPath);
    return { relPath, title, body };
  } catch (err) {
    if (isNotFound(err)) throw new Error(`Note not found: ${requested}`);
    throw err;
  }
}

export function noteIdFor(vaultId: string, relPath: string): string {
  return `obsidian:${vaultId}#${relPath}`;
}
