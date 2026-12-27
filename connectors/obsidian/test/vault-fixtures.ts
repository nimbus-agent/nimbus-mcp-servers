// Temporary vaults shared by the Obsidian tool tests.

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CapturedTools, captureTools } from "../../../scripts/connector-tool-harness.ts";
import { registerObsidianTools } from "../src/tools.ts";

export const NOTE_A = `---
tags: [project, alpha]
---
# Alpha Note

Some words about distributed systems.
`;

export const NOTE_B = `# Beta Note

Nothing to see about gardening here.
`;

export interface DailyNoteReply {
  vault_id: string;
  vault_name: string;
  path: string;
  exists: boolean;
  size_bytes: number;
  tail: string;
}

/** Every temp dir the tests of one file made. */
export const tempDirs: string[] = [];

export function removeTempDirs(): void {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
}

/**
 * A real vault on disk.
 *
 * This connector reads the filesystem and nothing else, so there is no reason
 * to stand a fake in front of it: a temp directory exercises the same code the
 * operator's machine will.
 */
export function vault(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "obsidian-"));
  tempDirs.push(root);
  mkdirSync(join(root, ".obsidian"), { recursive: true });
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(root, ...rel.split("/"));
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, body, "utf8");
  }
  return root;
}

/** Registers the tools with exactly these vaults configured. */
export function configureVaults(...vaultRoots: string[]): CapturedTools {
  process.env["OBSIDIAN_VAULT_PATHS_JSON"] = JSON.stringify(vaultRoots);
  return captureTools(registerObsidianTools);
}

/** A vault with `daily-notes.json` set to `config`, configured as the only vault. */
export async function dailyVault(
  config: Record<string, string> | undefined,
  files: Record<string, string> = {},
): Promise<{ root: string; configured: CapturedTools; id: string }> {
  const root = vault({ "seed.md": "# Seed\n", ...files });
  if (config !== undefined) {
    writeFileSync(join(root, ".obsidian", "daily-notes.json"), JSON.stringify(config), "utf8");
  }
  const configured = configureVaults(root);
  const listed = (await configured.callJson("obsidian_list", {})) as { vault_id: string }[];
  return { root, configured, id: listed[0]?.vault_id ?? "" };
}

/** A fresh directory outside every vault. */
export function outsideDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "obsidian-outside-"));
  tempDirs.push(dir);
  return dir;
}

/**
 * A directory link at `link` to `target`. A junction, so making one needs no privilege on
 * Windows; on macOS and Linux the type is ignored and it is an ordinary directory symlink. So
 * every directory-link test runs on all three systems.
 */
export function dirLink(target: string, link: string): void {
  symlinkSync(target, link, "junction");
}
