import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseStorybookIndex, type StorybookStory } from "@nimbus-dev/sdk";
import { requiredEnv } from "../../../shared/env-json-api.ts";

export type { StorybookStory };
export { parseStorybookIndex };

/**
 * Local-only reader for a Storybook component/story manifest. This module is the
 * MCP-server-side counterpart of the gateway's `mapStorybookStoryToItem` mapper:
 * it reads the `index.json` (v7+) or legacy `stories.json` (v6) manifest that
 * `storybook build` writes to disk and returns story-level METADATA.
 *
 * No browser, no dev-server connection, no code execution — a pure filesystem
 * read of one JSON manifest under the configured Storybook output dir.
 */

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MANIFEST_NAMES = ["index.json", "stories.json"] as const;

/**
 * Resolve the configured Storybook dir from the environment. Throws when unset so
 * the MCP tools surface a clear error rather than reading an empty path.
 */
export function storybookDir(): string {
  return resolve(requiredEnv("STORYBOOK_DIR"));
}

/**
 * A manifest that cannot be used, or none at all. It reaches the caller as the tool's error: an
 * empty list here read as "this Storybook has no stories", which hid a mistyped folder, a build
 * that was never run and a broken file behind an answer that looked like success.
 */
class ManifestProblem extends Error {}

function parseManifest(buf: Buffer, path: string): unknown {
  try {
    return JSON.parse(buf.toString("utf8")) as unknown;
  } catch {
    throw new ManifestProblem(`${path} is not valid JSON`);
  }
}

/** Why neither manifest name could be read under `root`. */
async function whyNoManifest(root: string): Promise<string> {
  const where = `${root} (set by STORYBOOK_DIR)`;
  try {
    if (!(await stat(root)).isDirectory()) return `${where} is a file, not a folder`;
  } catch {
    return `The folder ${where} does not exist`;
  }
  return `No ${MANIFEST_NAMES.join(" or ")} in the folder ${where}`;
}

async function readManifest(root: string): Promise<unknown> {
  // The first manifest that is there but unusable: reported only when the other name gives nothing.
  let problem: ManifestProblem | undefined;
  for (const name of MANIFEST_NAMES) {
    try {
      const buf = await readFile(join(root, name)); // NOSONAR S9382: a fallback chain, not independent reads — stories.json is read only when index.json cannot be read or parsed, and index.json must win when both exist.
      if (buf.byteLength > MAX_FILE_BYTES) {
        throw new ManifestProblem(`${join(root, name)} is larger than 16 MiB and was not read`);
      }
      return parseManifest(buf, join(root, name));
    } catch (cause) {
      if (cause instanceof ManifestProblem) problem ??= cause;
      // otherwise it is not there: try the next candidate name
    }
  }
  throw problem ?? new ManifestProblem(await whyNoManifest(root));
}

/** Read + parse all stories from the manifest under the configured dir. */
export async function loadStories(): Promise<StorybookStory[]> {
  return parseStorybookIndex(await readManifest(storybookDir()));
}

/** Substring search over story id / component title / story name / tags. */
export function filterStories(stories: readonly StorybookStory[], query: string): StorybookStory[] {
  const q = query.trim().toLowerCase();
  if (q === "") {
    return [...stories];
  }
  return stories.filter(
    (s) =>
      s.id.toLowerCase().includes(q) ||
      (s.title ?? "").toLowerCase().includes(q) ||
      (s.name ?? "").toLowerCase().includes(q) ||
      s.tags.some((t) => t.toLowerCase().includes(q)),
  );
}
