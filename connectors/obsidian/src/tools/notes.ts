/** Listing a vault's notes and reading one with its frontmatter and title. */

import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { assertRealpathWithinVault, assertWithinVault, realPath } from "./vault-paths.ts";
import { DEFAULT_IGNORED_DIR_NAMES, VAULT_MARKER } from "./vaults.ts";

function listNotesInVault(vaultRoot: string): readonly string[] {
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
    if (isSettingsFolderName(e) || DEFAULT_IGNORED_DIR_NAMES.has(e)) continue;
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
      out.push(slashed(relative(vaultRoot, full)));
    } else if (isDir) {
      walkNotes(full, vaultRoot, out);
    }
  }
}

export const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

const H1_RE = /^#\s+(\S.*)$/m;

interface NoteText {
  readonly title: string;
  readonly body: string;
  readonly raw: string;
}

function readNote(vaultRoot: string, relPath: string): NoteText {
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

/** Every note of the vault, read. One that was removed since the folder was listed is left out. */
export function* readNotesInVault(
  vaultRoot: string,
): Generator<NoteText & { readonly relPath: string }> {
  for (const relPath of listNotesInVault(vaultRoot)) {
    let note: NoteText;
    try {
      note = readNote(vaultRoot, relPath);
    } catch (err) {
      if (isNotFound(err)) continue;
      throw err;
    }
    yield { relPath, ...note };
  }
}

/**
 * A note's path as its id spells it: folders parted by forward slashes. Only Windows parts folders
 * with a backslash; elsewhere it is a character of a file's name and stays one, so the path still
 * names that file.
 */
function slashed(rel: string): string {
  return sep === "\\" ? rel.replaceAll("\\", "/") : rel;
}

/**
 * The vault's settings folder, whatever its case: most filesystems open `.OBSIDIAN` as `.obsidian`.
 * One rule for the walk and for a requested path, so every note that is listed can be read.
 */
function isSettingsFolderName(name: string): boolean {
  return name.toLowerCase() === VAULT_MARKER;
}

/**
 * Whether `rel` (as {@link slashed} spells it, relative to the vault) is a note the tools serve: a
 * `.md` file with no part of its path in the settings folder or an ignored folder.
 */
function isServedNotePath(rel: string): boolean {
  if (!rel.toLowerCase().endsWith(".md")) return false;
  return !rel
    .split("/")
    .some((part) => isSettingsFolderName(part) || DEFAULT_IGNORED_DIR_NAMES.has(part));
}

/**
 * The codes of "there is no such note": nothing there, a folder there, a file on the way, or a name
 * no file can have (too long, or with a null byte, which the runtime refuses as an argument).
 */
const NOT_FOUND_CODES: ReadonlySet<string> = new Set([
  "ENOENT",
  "EISDIR",
  "ENOTDIR",
  "ENAMETOOLONG",
  "ERR_INVALID_ARG_VALUE",
]);

function isNotFound(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && NOT_FOUND_CODES.has(code);
}

/**
 * The note `obsidian_get` was asked for by a path the caller wrote. Reads a `.md` file outside the
 * settings folder and the ignored folders, and nothing else in the vault: not another kind of
 * file, and nothing under `.obsidian`, where sync and publishing plugins keep their tokens. Every
 * note `obsidian_list` returns passes; so does a note of a vault nested in this one, which the
 * list gives under its own vault. The check is made on the path as asked and again on the place it
 * really names, so no other spelling of the settings folder (a link inside the vault, a trailing
 * dot on Windows) gets past it.
 *
 * `relPath` in the result parts folders with forward slashes on every platform, so a note of this
 * vault gets the id it is listed under however its path was typed. A note of a nested vault read
 * this way does not: its id here is this vault's with the path from this vault, while the list
 * gives it the nested vault's id and the path from there.
 * A note that is not there is "Note not found", never the runtime's message with its full path.
 */
export function readRequestedNote(
  vaultRoot: string,
  requested: string,
): { relPath: string; title: string; body: string } {
  const root = resolve(vaultRoot);
  const abs = assertWithinVault(root, requested);
  const relPath = slashed(relative(root, abs));
  if (!isServedNotePath(relPath)) {
    throw new Error(`Not a note in this vault: ${requested}`);
  }
  assertRealpathWithinVault(root, abs, requested);
  let real: string;
  try {
    real = realPath(abs);
  } catch (err) {
    if (isNotFound(err)) throw new Error(`Note not found: ${requested}`);
    throw err;
  }
  if (!isServedNotePath(slashed(relative(realPath(root), real)))) {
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
