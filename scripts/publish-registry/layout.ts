/** The fixed places every file sits at; no path comes from argv. */

import { join } from "node:path";
import { isInside } from "./files.ts";

/** The fixed places, relative to their base, of everything the script reads. */
export const LAYOUT = {
  registry: "registry",
  bundle: join("connectors", "readwise", "dist", "server.js"),
  cli: join("nimbus-cli", process.platform === "win32" ? "nimbus.exe" : "nimbus"),
  keyDir: "nimbus-keys",
  publisherKey: "publisher.key",
  rootKey: "root.key",
  packageDir: "nimbus-package",
  packageFile: "package.tgz",
  scoresDir: "registry-scores",
  scoresFile: "scores.json",
} as const;

export interface Layout {
  registryDir: string;
  bundle: string;
  cli: string;
  publisherKeyFile: string;
  rootKeyFile: string;
  packageDir: string;
  packageFile: string;
  scoresDir: string;
  scoresFile: string;
}

/** Every path the script uses: constant names joined onto the two bases. Nothing from argv. */
export function fixedLayout(workspace: string, tempDir: string): Layout {
  return {
    registryDir: join(workspace, LAYOUT.registry),
    bundle: join(workspace, LAYOUT.bundle),
    cli: join(tempDir, LAYOUT.cli),
    publisherKeyFile: join(tempDir, LAYOUT.keyDir, LAYOUT.publisherKey),
    rootKeyFile: join(tempDir, LAYOUT.keyDir, LAYOUT.rootKey),
    packageDir: join(tempDir, LAYOUT.packageDir),
    packageFile: join(tempDir, LAYOUT.packageDir, LAYOUT.packageFile),
    scoresDir: join(tempDir, LAYOUT.scoresDir),
    scoresFile: join(tempDir, LAYOUT.scoresDir, LAYOUT.scoresFile),
  };
}

/**
 * Refuse a key or scores file that sits inside a directory it must never be in: a key in the
 * registry is one `git add -A` from published; one in the package dir would be packed.
 */
export function assertOutside(
  file: string,
  dirs: Array<[dir: string, name: string]>,
  what: string,
): void {
  for (const [dir, name] of dirs) {
    if (isInside(dir, file)) throw new Error(`${what} is inside ${name}`);
  }
}
