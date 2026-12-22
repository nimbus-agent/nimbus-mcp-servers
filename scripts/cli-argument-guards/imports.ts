import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CONNECTORS, ROOT } from "./tree.ts";

/** The one file that starts a process, held to that by `spawn-chokepoint.test.ts`. */
const SPAWN_CHOKEPOINT = join(ROOT, "shared", "nimbus-spawn.ts");

const transpiler = new Bun.Transpiler({ loader: "ts" });

/** The relative specifiers `file` imports — statically, dynamically or by `require` — memoised. */
const relativeImports = new Map<string, readonly string[]>();
function relativeImportsOf(file: string): readonly string[] {
  let found = relativeImports.get(file);
  if (found === undefined) {
    // The transpiler refuses a `#!` line, which an entry point may start with.
    const source = readFileSync(file, "utf8").replace(/^#![^\n]*/, "");
    found = transpiler
      .scanImports(source)
      .map((i) => i.path)
      .filter((path) => path.startsWith("."));
    relativeImports.set(file, found);
  }
  return found;
}

/** The source file a relative specifier in `from` names: as written, or with `.ts` added. */
function resolveImport(from: string, specifier: string): string {
  const base = resolve(dirname(from), specifier);
  for (const candidate of [base, `${base}.ts`]) {
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile() === true) {
      return candidate;
    }
  }
  throw new Error(`${from} imports ${specifier}, which names no file`);
}

/**
 * Whether `file`'s imports, followed through every relative specifier, reach `target`. A type-only
 * import is not followed: it cannot call anything. An import that names no file fails the sweep
 * rather than ending the search early, so a connector cannot drop out of it unnoticed.
 */
export function importsReach(file: string, target: string, seen = new Set<string>()): boolean {
  if (file === target) {
    return true;
  }
  if (seen.has(file)) {
    return false;
  }
  seen.add(file);
  return relativeImportsOf(file).some(
    (specifier) =>
      !specifier.endsWith(".json") && importsReach(resolveImport(file, specifier), target, seen),
  );
}

/**
 * Connectors whose sources reach the spawn chokepoint through their imports, however indirectly:
 * through `run-cli-json.ts`, `cli-json-kit.ts` or any shared helper written later.
 */
export function spawningConnectors(): string[] {
  return readdirSync(CONNECTORS, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((id) => {
      const src = join(CONNECTORS, id, "src");
      const seen = new Set<string>();
      return [...new Bun.Glob("**/*.{ts,js,mjs,cjs}").scanSync({ cwd: src })]
        .filter((file) => !/\.test\.[cm]?[jt]s$/.test(file))
        .some((file) => importsReach(join(src, file), SPAWN_CHOKEPOINT, seen));
    })
    .sort((a, b) => a.localeCompare(b));
}
