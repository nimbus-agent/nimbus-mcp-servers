/** Listing, reading and searching notes. */

import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  FRONTMATTER_RE,
  listNotesInVault,
  noteIdFor,
  readNote,
  readRequestedNote,
} from "./notes.ts";
import type { ObsidianRegistrars } from "./registrars.ts";
import { syncToolHandler } from "./vault-paths.ts";
import {
  configuredVaultIds,
  requireSomeVault,
  requireVault,
  VAULT_NOT_FOUND,
  type VaultEntry,
} from "./vaults.ts";

interface ListedNote {
  id: string;
  vault_id: string;
  vault_name: string;
  path: string;
  title: string;
}

/** The tag to look for. Frontmatter lists a tag without the `#` a person types in a note body. */
function wantedTag(asked: string | undefined): string | undefined {
  const tag = asked?.replace(/^#+/, "");
  if (tag === "") {
    throw new Error("tag names no tag: give the tag's name after the #");
  }
  return tag;
}

function frontmatterHas(raw: string, tag: string): boolean {
  return FRONTMATTER_RE.exec(raw)?.[1]?.includes(tag) === true;
}

/** Up to `limit` notes of `vaults`, in order, keeping those whose frontmatter has `tag`. */
function listedNotes(
  vaults: readonly VaultEntry[],
  tag: string | undefined,
  limit: number,
): ListedNote[] {
  const out: ListedNote[] = [];
  for (const v of vaults) {
    for (const rel of listNotesInVault(v.root)) {
      if (out.length >= limit) return out;
      const { title, raw } = readNote(v.root, rel);
      if (tag !== undefined && !frontmatterHas(raw, tag)) continue;
      out.push({ id: noteIdFor(v.id, rel), vault_id: v.id, vault_name: v.name, path: rel, title });
    }
  }
  return out;
}

export function registerNoteTools(kit: ObsidianRegistrars): void {
  const { VAULTS, DISCOVERY, reg } = kit;

  const obsidianListSchema = z.object({
    vault: z.string().min(1).optional(),
    tag: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(500).optional(),
  });

  reg(
    "obsidian_list",
    // The text a tool lists is part of what an approval of it would cover, so a shipped tool keeps
    // its description. What changed since is in the README: `tag` with or without its leading `#`.
    "List Obsidian notes (optionally filtered by vault id, vault path, or frontmatter tag).",
    obsidianListSchema,
    syncToolHandler((parsed) => {
      requireSomeVault(DISCOVERY);
      const limit = parsed.limit ?? 200;
      const filterVault =
        parsed.vault === undefined
          ? undefined
          : requireVault(VAULTS, parsed.vault, "Unknown vault");
      const targetVaults = filterVault === undefined ? VAULTS : [filterVault];
      return jsonResult(listedNotes(targetVaults, wantedTag(parsed.tag), limit));
    }),
  );

  const obsidianGetSchema = z.object({
    id: z.string().min(1).optional(),
    vault: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
  });

  reg(
    "obsidian_get",
    // As shipped (see obsidian_list above). Which files it reads is in the README and in the
    // refusal a caller gets for any other file.
    "Read a single Obsidian note by id, or by (vault, path) pair.",
    obsidianGetSchema,
    syncToolHandler((parsed) => {
      let v: VaultEntry | undefined;
      let rel = "";
      if (parsed.id !== undefined) {
        const m = /^obsidian:([0-9a-f]{12})#(.+)$/.exec(parsed.id);
        if (m === null) {
          throw new Error(`Invalid obsidian id: ${parsed.id}`);
        }
        v = VAULTS.find((x) => x.id === m[1]);
        rel = m[2] ?? "";
      } else if (parsed.vault !== undefined && parsed.path !== undefined) {
        v = requireVault(VAULTS, parsed.vault, VAULT_NOT_FOUND);
        rel = parsed.path;
      } else {
        throw new Error("obsidian_get requires either `id` or both `vault` and `path`");
      }
      if (v === undefined) {
        throw new Error(`${VAULT_NOT_FOUND}. Configured vault ids: ${configuredVaultIds(VAULTS)}`);
      }
      const note = readRequestedNote(v.root, rel);
      return jsonResult({
        id: noteIdFor(v.id, note.relPath),
        vault_id: v.id,
        vault_name: v.name,
        path: note.relPath,
        title: note.title,
        body: note.body,
      });
    }),
  );

  const obsidianSearchSchema = z.object({
    query: z.string().min(1),
    vault: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  });

  reg(
    "obsidian_search",
    "Substring-match against note title and body across all configured vaults.",
    obsidianSearchSchema,
    syncToolHandler((parsed) => {
      requireSomeVault(DISCOVERY);
      const limit = parsed.limit ?? 50;
      const needle = parsed.query.toLowerCase();
      const targets =
        parsed.vault === undefined ? VAULTS : [requireVault(VAULTS, parsed.vault, "Unknown vault")];
      const out: Array<{
        id: string;
        vault_id: string;
        path: string;
        title: string;
        snippet: string;
      }> = [];
      outer: for (const v of targets) {
        for (const rel of listNotesInVault(v.root)) {
          if (out.length >= limit) break outer;
          const note = readNote(v.root, rel);
          const titleHit = note.title.toLowerCase().includes(needle);
          const bodyHitIdx = note.body.toLowerCase().indexOf(needle);
          if (!titleHit && bodyHitIdx < 0) continue;
          const start = Math.max(0, bodyHitIdx - 60);
          const snippet = bodyHitIdx >= 0 ? note.body.slice(start, start + 240) : "";
          out.push({
            id: noteIdFor(v.id, rel),
            vault_id: v.id,
            path: rel,
            title: note.title,
            snippet,
          });
        }
      }
      return jsonResult(out);
    }),
  );
}
