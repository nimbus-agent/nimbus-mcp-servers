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
import { captureTools } from "./connector-tool-harness.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

/**
 * A `*_TOOL_NAMES` export written as a plain list of string literals.
 *
 * Deliberately does not match a DERIVED list — readwise builds its names from
 * `collectionToolNames(...)`, which is already in step with the code by
 * construction, and replacing it with a literal would be a regression.
 */
const NAMES_DECL =
  /export const ([A-Z0-9_]+_TOOL_NAMES) = \[(?:\s*"[a-z0-9_]+",)*\s*\] as const;/gs;

/** One connector whose declared names disagree with its registered ones. */
export interface ToolNamesDrift {
  readonly connector: string;
  readonly file: string;
  readonly constant: string;
  readonly declared: readonly string[];
  readonly registered: readonly string[];
}

/**
 * The module to import for a connector's registrar: `src/tools.ts` when it has
 * one, otherwise an `import.meta.main`-guarded `src/server.ts`. An unguarded
 * entry point is skipped — importing it would open a stdio transport.
 */
function registrarModule(src: string): string | undefined {
  const tools = join(src, "tools.ts");
  if (existsSync(tools)) {
    return tools;
  }
  const server = join(src, "server.ts");
  return existsSync(server) && readFileSync(server, "utf8").includes("import.meta.main")
    ? server
    : undefined;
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

function render(constant: string, names: readonly string[]): string {
  const entries = names.map((n) => `  "${n}",\n`).join("");
  return `export const ${constant} = [\n${entries}] as const;`;
}

/** A connector with a literal `*_TOOL_NAMES` list, in its registrar's module or beside it. */
interface DeclaredNames {
  readonly connector: string;
  readonly module: string;
  readonly lists: readonly NamesList[];
}

/** Every connector under `root` with a literal list to check, in directory order. */
function declaredConnectors(root: string): DeclaredNames[] {
  const out: DeclaredNames[] = [];
  for (const entry of readdirSync(join(root, "connectors"), { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const src = join(root, "connectors", entry.name, "src");
    const module = registrarModule(src);
    if (module === undefined) {
      continue;
    }
    const lists = [module, ...sourceModules(src)].flatMap(namesLists);
    if (lists.length > 0) {
      out.push({ connector: entry.name, module, lists });
    }
  }
  return out;
}

/**
 * Compare every connector's declared names against its registered ones.
 *
 * Names are compared in REGISTRATION order, not sorted: the constant is written
 * in the order the tools are registered and several connectors' tests assert
 * that order.
 */
export async function findToolNamesDrift(root: string = ROOT): Promise<ToolNamesDrift[]> {
  const drift: ToolNamesDrift[] = [];
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  try {
    // No import depends on another, and each module stays paired with its own connector, so the
    // modules load together; the comparison below still runs, and reports, in directory order.
    // allSettled, not all: every load has finished before anything below runs, the `finally`
    // included, and a module that fails to load is reported as the first such in directory order
    // rather than as whichever failed first, so the error does not depend on how loads interleave.
    const loads = await Promise.allSettled(
      declaredConnectors(root).map(async (c) => ({
        ...c,
        mod: (await import(c.module)) as Record<string, unknown>,
      })),
    );
    for (const load of loads) {
      if (load.status === "rejected") {
        throw load.reason;
      }
      const { connector, lists, mod } = load.value;
      // The registrar's own export says which list is meant: a module may keep another for itself.
      const list = lists.find((l) => l.constant in mod);
      const register = Object.entries(mod).find(
        ([name, value]) =>
          /^register[A-Za-z]+Tools$/.test(name) && typeof value === "function" && value.length <= 2,
      )?.[1];
      if (list === undefined || register === undefined) {
        continue;
      }
      let registered: string[];
      try {
        registered = captureTools(
          register as Parameters<typeof captureTools>[0],
        ).registrationOrder();
      } catch {
        // A registrar that needs injected collaborators cannot be driven here;
        // its own test covers it.
        continue;
      }
      const { file, constant, names: declared } = list;
      if (registered.join(" ") !== declared.join(" ")) {
        drift.push({ connector, file, constant, declared, registered });
      }
    }
  } finally {
    resetConnectorModeForTests();
  }
  return drift;
}

/** Rewrite the stale declarations. Returns the connectors that were updated. */
export async function syncToolNames(root: string = ROOT): Promise<string[]> {
  const drift = await findToolNamesDrift(root);
  for (const item of drift) {
    const list = namesLists(item.file).find((l) => l.constant === item.constant);
    if (list === undefined) {
      continue;
    }
    const src = readFileSync(item.file, "utf8");
    writeFileSync(
      item.file,
      src.replace(list.text, render(list.constant, item.registered)),
      "utf8",
    );
  }
  return drift.map((d) => d.connector);
}

/**
 * The script: with `--check`, report the drift and return 1 when there is any; without it,
 * rewrite the stale declarations. Returns the process exit code.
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
    const drift = await findToolNamesDrift(root);
    for (const item of drift) {
      write(
        `::error file=${item.file}::${item.connector} declares [${item.declared.join(", ")}] but registers [${item.registered.join(", ")}]\n`,
      );
    }
    write(
      drift.length === 0
        ? "tool names: ok\n"
        : `tool names: ${String(drift.length)} out of date — run \`bun run sync:tool-names\`\n`,
    );
    return drift.length === 0 ? 0 : 1;
  }
  const updated = await syncToolNames(root);
  write(
    updated.length === 0
      ? "tool names: already in sync\n"
      : `tool names: updated ${updated.join(", ")}\n`,
  );
  return 0;
}

if (import.meta.main) {
  process.exit(await main(process.argv));
}
