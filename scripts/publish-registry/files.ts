/** Paths the steps will touch: each of the expected kind, never a symlink. */

import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, type Stats } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

// ---------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------

export type PathKind = "file" | "directory";

export function lstatOrNull(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** Whether `child` (absolute, real) is strictly inside `parent` (absolute, real). */
export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  const prefix = parent.endsWith(sep) ? parent : parent + sep;
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && child.startsWith(prefix);
}

/**
 * `input` (relative to `cwd`) as a real absolute path: it must exist as `kind`, must not itself be
 * a symlink, and — when `base` is given — must resolve strictly inside `base`.
 */
export function checkedPath(
  input: string,
  opts: { cwd: string; kind: PathKind; what: string; base?: string },
): string {
  if (input === "") throw new Error(`${opts.what} is empty`);
  const candidate = resolve(opts.cwd, input);
  const stats = lstatOrNull(candidate);
  if (stats === null) throw new Error(`${opts.what} ${candidate} does not exist`);
  if (stats.isSymbolicLink()) throw new Error(`${opts.what} ${candidate} is a symlink`);
  const rightKind = opts.kind === "file" ? stats.isFile() : stats.isDirectory();
  if (!rightKind) throw new Error(`${opts.what} ${candidate} is not a ${opts.kind}`);
  const real = realpathSync(candidate);
  if (opts.base !== undefined) {
    const base = realpathSync(resolve(opts.cwd, opts.base));
    if (!isInside(base, real)) {
      throw new Error(`${opts.what} ${candidate} is outside ${base}, where it must be`);
    }
  }
  return real;
}

/** The SHA-256 of a regular file, as 64 lowercase hex. */
export function sha256OfFile(file: string, what: string): string {
  const stats = lstatOrNull(file);
  if (stats === null) throw new Error(`${what} ${file} does not exist`);
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`${what} ${file} is not a regular file`);
  }
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}
