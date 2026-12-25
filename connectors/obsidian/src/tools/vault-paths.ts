/** Keeping every file path inside its vault, symlinks included. */

import { lstatSync, realpathSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import type { McpListResult } from "../../../../shared/mcp-tool-kit.ts";

export function stripTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && (s.charAt(end - 1) === "/" || s.charAt(end - 1) === "\\")) end--;
  return s.slice(0, end);
}

export function assertWithinVault(vaultRoot: string, relPath: string): string {
  const resolvedRoot = resolve(vaultRoot);
  const candidate = resolve(resolvedRoot, relPath);
  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + sep)) {
    throw new Error(`Path escapes vault: ${relPath}`);
  }
  return candidate;
}

/** Whether anything, a dangling link included, sits at `p`. */
export function pathEntryExists(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * The place `p` really names, symlinks resolved. The operating system's own answer comes first: the
 * JavaScript `realpathSync` reads every folder from the drive root down, and the gateway's Windows
 * sandbox may not read `C:\\`, so every append failed with EPERM. Some virtual drives cannot answer
 * the native call, and only there is the JavaScript one asked. Both resolve links, so containment is
 * the same either way; when both fail, the native error is the one to report.
 */
export function realPath(p: string): string {
  try {
    return realpathSync.native(p);
  } catch (nativeError) {
    try {
      return realpathSync(p);
    } catch {
      throw nativeError;
    }
  }
}

/**
 * Refuse `abs` (a path `assertWithinVault` already accepted) when the place it really names is
 * outside the vault: a folder or note that is, or passes through, a symlink or junction out of the
 * vault. `assertWithinVault` compares strings, so it cannot see a link.
 *
 * The note, and the folders above it, may not exist yet (the append creates them), so the check
 * resolves the deepest part of the path that does exist; whatever is created below it is created
 * inside it. A dangling link cannot be resolved and is refused. The check and the later open are
 * two system calls, so a link swapped in between them is not seen here: the gateway's sandbox,
 * which grants only the vaults, is the boundary (stated bound).
 */
export function assertRealpathWithinVault(vaultRoot: string, abs: string, relPath: string): void {
  const realRoot = realPath(resolve(vaultRoot));
  const prefix = realRoot.endsWith(sep) ? realRoot : realRoot + sep;
  let probe = abs;
  while (!pathEntryExists(probe)) {
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  let real: string;
  try {
    real = realPath(probe);
  } catch {
    throw new Error(`Path escapes vault: ${relPath}`);
  }
  if (real !== realRoot && !real.startsWith(prefix)) {
    throw new Error(`Path escapes vault: ${relPath}`);
  }
}

/**
 * Adapt a synchronous tool body — every obsidian tool works the vault with synchronous file I/O —
 * to the registrars' Promise-returning handler contract.
 *
 * Run inside `Promise.resolve().then`, ON PURPOSE: a body that throws (a malformed id, an unknown vault, an
 * unreadable note) must REJECT, as every other tool call does. `Promise.resolve(body(parsed))`
 * would throw at the call site instead.
 */
export function syncToolHandler<T>(
  body: (parsed: T) => McpListResult,
): (parsed: T) => Promise<McpListResult> {
  return (parsed) => Promise.resolve().then(() => body(parsed));
}
