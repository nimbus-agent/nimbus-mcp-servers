#!/usr/bin/env bun
/**
 * Keep each connector's `*_TOOL_NAMES` export in step with what its registrar
 * actually registers.
 *
 * The constant is what several tests compare the live surface against, so it is
 * only worth having if it is DERIVED from the code rather than typed out beside
 * it. `bun run sync:tool-names` rewrites the stale ones; `--check` reports them
 * without writing, which is what the gate test runs.
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resetConnectorModeForTests, setConnectorMode } from "../shared/connector-mode.ts";
import { captureTools, withEnv } from "./connector-tool-harness.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

/** Any `*_TOOL_NAMES` export, however it is written: the connector has a list to compare. */
const ANY_NAMES_DECL = /^export const [A-Z0-9_]+_TOOL_NAMES\b/m;

/**
 * A `*_TOOL_NAMES` export written as a plain list of string literals, on one line (as Biome
 * writes a short one) or several: the form `syncToolNames` can rewrite.
 *
 * Deliberately does not match a DERIVED list — readwise builds its names from
 * `collectionToolNames(...)`, and replacing that with a literal would be a regression. Such a
 * list is still compared: the comparison reads the exported value, never this text.
 */
const NAMES_DECL =
  /export const ([A-Z0-9_]+_TOOL_NAMES) = \[(?:\s*"[a-z0-9_]+",?)*\s*\] as const;/g;

/** The width `biome.json` formats to: a list that fits is written on one line. */
const LINE_WIDTH = 100;

/**
 * What a connector must have in its environment before it registers anything. Only connectors
 * that refuse without it belong here; the values name nothing real.
 */
const REGISTRATION_ENV: Readonly<Record<string, Record<string, string>>> = {
  obsidian: { OBSIDIAN_VAULT_PATHS_JSON: "[]" },
};

/** One connector whose declared names disagree with its registered ones. */
export interface ToolNamesDrift {
  readonly connector: string;
  /** Where the list is written out; the registrar's module when it is derived. */
  readonly file: string;
  readonly constant: string;
  readonly declared: readonly string[];
  readonly registered: readonly string[];
}

/** A connector that has a list which could not be compared, and why. */
export interface UncheckedConnector {
  readonly connector: string;
  readonly reason: string;
}

/** What became of every connector: each is in exactly one of the last three. */
export interface ToolNamesReport {
  readonly drift: readonly ToolNamesDrift[];
  readonly compared: readonly string[];
  readonly unchecked: readonly UncheckedConnector[];
  readonly withoutList: readonly string[];
}

type Module = Record<string, unknown>;
type Registrar = (...args: never[]) => unknown;

/**
 * The modules a connector's list and registrar may be exported from: `src/tools.ts`, and
 * `src/server.ts` when it is guarded by `import.meta.main`. An unguarded entry point is left out —
 * importing it would open a stdio transport.
 */
function registrarModules(src: string): string[] {
  const tools = join(src, "tools.ts");
  const server = join(src, "server.ts");
  const out = existsSync(tools) ? [tools] : [];
  if (existsSync(server) && readFileSync(server, "utf8").includes("import.meta.main")) {
    out.push(server);
  }
  return out;
}

/** One `*_TOOL_NAMES` list, as a module writes it out. */
interface NamesList {
  readonly file: string;
  readonly constant: string;
  readonly text: string;
  readonly names: readonly string[];
}

/** Every literal `*_TOOL_NAMES` list one module writes out. */
function namesLists(file: string): NamesList[] {
  return [...readFileSync(file, "utf8").matchAll(NAMES_DECL)].map(([text, constant = ""]) => ({
    file,
    constant,
    text,
    names: [...text.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1] ?? ""),
  }));
}

/** Every non-test module under `src/`. */
function sourceModules(src: string): string[] {
  return readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .map((file) => join(src, file));
}

/** The declaration as Biome formats it, so a rewritten file still passes the lint. */
function render(constant: string, names: readonly string[]): string {
  const line = `export const ${constant} = [${names.map((n) => `"${n}"`).join(", ")}] as const;`;
  if (line.length <= LINE_WIDTH) {
    return line;
  }
  const entries = names.map((n) => `  "${n}",\n`).join("");
  return `export const ${constant} = [\n${entries}] as const;`;
}

/** A connector directory, the modules to import for it and the lists its sources write out. */
interface Candidate {
  readonly connector: string;
  readonly modules: readonly string[];
  readonly hasList: boolean;
  readonly lists: readonly NamesList[];
}

/** Every connector under `root`, in directory order. */
function candidates(root: string): Candidate[] {
  const out: Candidate[] = [];
  for (const entry of readdirSync(join(root, "connectors"), { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const src = join(root, "connectors", entry.name, "src");
    const sources = existsSync(src) ? sourceModules(src) : [];
    out.push({
      connector: entry.name,
      modules: registrarModules(src),
      hasList: sources.some((file) => ANY_NAMES_DECL.test(readFileSync(file, "utf8"))),
      lists: sources.flatMap(namesLists),
    });
  }
  return out;
}

/** The `register…Tools` function `mod` exports: one that needs no injected client, if there is one. */
function registrarOf(mod: Module): Registrar | undefined {
  const all = Object.entries(mod).flatMap(([name, value]) =>
    /^register[A-Za-z0-9]+Tools$/.test(name) && typeof value === "function"
      ? [value as Registrar]
      : [],
  );
  return all.find((register) => register.length <= 2) ?? all[0];
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * One connector's declared and registered names, or why they could not be read. A registrar that
 * takes a client gets a stand-in: registering a tool does not call it, and one that did would throw
 * and be reported here.
 */
async function namesOf(
  connector: string,
  mods: readonly Module[],
): Promise<{ constant: string; declared: string[]; registered: string[] } | string> {
  const all = mods.flatMap((mod) =>
    Object.entries(mod).filter(([name]) => name.endsWith("_TOOL_NAMES")),
  );
  // A server.ts may re-export the list of its tools.ts: the same name for the same value is one list.
  const exported = all.filter(
    ([name, value], i) => all.findIndex(([n, v]) => n === name && v === value) === i,
  );
  const [first, second] = exported;
  if (first === undefined) {
    return "its *_TOOL_NAMES list is not exported by src/tools.ts or a guarded src/server.ts";
  }
  if (second !== undefined) {
    return `it exports more than one list (${exported.map(([name]) => name).join(", ")})`;
  }
  const [constant, value] = first;
  if (!Array.isArray(value)) {
    return `${constant} is not a list`;
  }
  const register = mods.map(registrarOf).find((r) => r !== undefined);
  if (register === undefined) {
    return "no register…Tools function is exported by src/tools.ts or a guarded src/server.ts";
  }
  try {
    const registered = await withEnv(REGISTRATION_ENV[connector] ?? {}, () =>
      captureTools(register as Parameters<typeof captureTools>[0]).registrationOrder(),
    );
    return { constant, declared: value.map(String), registered };
  } catch (err) {
    return `its tools could not be registered: ${messageOf(err)}`;
  }
}

/**
 * Compare every connector's declared names against its registered ones, and say which connectors
 * could not be compared.
 *
 * Names are compared in REGISTRATION order, not sorted: the constant is written
 * in the order the tools are registered and several connectors' tests assert
 * that order.
 */
export async function compareToolNames(root: string = ROOT): Promise<ToolNamesReport> {
  const drift: ToolNamesDrift[] = [];
  const compared: string[] = [];
  const unchecked: UncheckedConnector[] = [];
  const all = candidates(root);
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  try {
    // No import depends on another, and each module stays paired with its own connector, so the
    // modules load together; the comparison below still runs, and reports, in directory order.
    // allSettled, not all: every load has finished before anything below runs, the `finally`
    // included, and a module that fails to load is reported as the first such in directory order
    // rather than as whichever failed first, so the error does not depend on how loads interleave.
    const loads = await Promise.allSettled(
      all
        .filter((c) => c.hasList)
        .map(async (c) => ({
          ...c,
          mods: await Promise.all(c.modules.map(async (m) => (await import(m)) as Module)),
        })),
    );
    for (const load of loads) {
      if (load.status === "rejected") {
        throw load.reason;
      }
      const { connector, modules, lists, mods } = load.value;
      const names = await namesOf(connector, mods);
      if (typeof names === "string") {
        unchecked.push({ connector, reason: names });
        continue;
      }
      compared.push(connector);
      if (names.registered.join(" ") !== names.declared.join(" ")) {
        // The registrar's own export says which list is meant: a module may keep another for itself.
        const file = lists.find((l) => l.constant === names.constant)?.file ?? modules[0] ?? "";
        drift.push({ connector, file, ...names });
      }
    }
  } finally {
    resetConnectorModeForTests();
  }
  return {
    drift,
    compared,
    unchecked,
    withoutList: all.filter((c) => !c.hasList).map((c) => c.connector),
  };
}

/** The drift alone, of {@link compareToolNames}. */
export async function findToolNamesDrift(root: string = ROOT): Promise<ToolNamesDrift[]> {
  return [...(await compareToolNames(root)).drift];
}

/** The stale list as its file writes it out; undefined when it is derived, which only a person can fix. */
function writtenOut(item: ToolNamesDrift): NamesList | undefined {
  return namesLists(item.file).find((l) => l.constant === item.constant);
}

function byHand(items: readonly ToolNamesDrift[]): string {
  const which = items.map((d) => `${d.connector} (${d.constant})`).join(", ");
  return `tool names: ${which} is not a plain list of strings; correct it by hand, sync:tool-names cannot\n`;
}

/** Rewrite the stale declarations that are written out as plain strings; `left` are the others. */
async function rewriteStale(root: string): Promise<{ updated: string[]; left: ToolNamesDrift[] }> {
  const updated: string[] = [];
  const left: ToolNamesDrift[] = [];
  for (const item of await findToolNamesDrift(root)) {
    const list = writtenOut(item);
    if (list === undefined) {
      left.push(item);
      continue;
    }
    const src = readFileSync(item.file, "utf8");
    writeFileSync(
      item.file,
      src.replace(list.text, render(list.constant, item.registered)),
      "utf8",
    );
    updated.push(item.connector);
  }
  return { updated, left };
}

/**
 * Rewrite the stale declarations. Returns the connectors that were updated; a stale list that is
 * not written out as plain strings is left for a person, and the check keeps reporting it.
 */
export async function syncToolNames(root: string = ROOT): Promise<string[]> {
  return (await rewriteStale(root)).updated;
}

/** `--check`: say what drifted, what could not be compared and how many were. Returns the exit code. */
async function check(root: string, write: (text: string) => void): Promise<number> {
  const { drift, compared, unchecked, withoutList } = await compareToolNames(root);
  for (const item of drift) {
    write(
      `::error file=${item.file}::${item.connector} declares [${item.declared.join(", ")}] but registers [${item.registered.join(", ")}]\n`,
    );
  }
  for (const { connector, reason } of unchecked) {
    write(`::error::${connector} was not compared: ${reason}\n`);
  }
  const left = drift.filter((item) => writtenOut(item) === undefined);
  const rewritable = drift.length - left.length;
  if (rewritable > 0) {
    write(`tool names: ${String(rewritable)} out of date — run \`bun run sync:tool-names\`\n`);
  }
  if (left.length > 0) {
    write(byHand(left));
  }
  const without = withoutList.length === 0 ? "" : `; no list: ${withoutList.join(", ")}`;
  const failed = drift.length + unchecked.length > 0;
  write(`tool names: ${failed ? "" : "ok, "}${String(compared.length)} compared${without}\n`);
  return failed ? 1 : 0;
}

/**
 * The script: with `--check`, report the drift and every connector that could not be compared, and
 * return 1 when there is either; without it, rewrite the stale declarations and return 1 when one
 * is left that only a person can correct. Returns the process exit code.
 *
 * Split out of the `import.meta.main` block so it can be tested — that guard is false under an
 * import, so anything inside it is unreachable to every in-process test (the reason
 * `check-connector-deps.ts` has `report()`).
 */
export async function main(
  argv: readonly string[],
  root: string = ROOT,
  write: (text: string) => void = (text) => {
    process.stdout.write(text);
  },
): Promise<number> {
  if (argv.includes("--check")) {
    return check(root, write);
  }
  const { updated, left } = await rewriteStale(root);
  if (updated.length > 0) {
    write(`tool names: updated ${updated.join(", ")}\n`);
  }
  if (left.length > 0) {
    write(byHand(left));
    return 1;
  }
  if (updated.length === 0) {
    write("tool names: already in sync\n");
  }
  return 0;
}

if (import.meta.main) {
  process.exit(await main(process.argv));
}
