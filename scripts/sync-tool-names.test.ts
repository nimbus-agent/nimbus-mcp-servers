import { afterEach, describe, expect, test } from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { bootOverStubbedStdio } from "./connector-tool-harness.ts";
import { compareToolNames, findToolNamesDrift, main, syncToolNames } from "./sync-tool-names.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

/** Every fixture root made by {@link fixture}, removed after the test that made it. */
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * A repo-shaped fixture with one connector whose `tools.ts` registers
 * `registered` and declares `declared`. Removed after the test.
 */
function fixture(opts: {
  declared: readonly string[];
  registered: readonly string[];
  file?: "tools.ts" | "server.ts";
  guard?: boolean;
}): string {
  const root = mkdtempSync(join(tmpdir(), "toolnames-"));
  roots.push(root);
  const dir = join(root, "connectors", "acme", "src");
  mkdirSync(dir, { recursive: true });
  const file = opts.file ?? "tools.ts";
  const registrations = opts.registered
    .map((n) => `  reg("${n}", "Describes ${n}.", {}, async () => ({ content: [] }));`)
    .join("\n");
  writeFileSync(
    join(dir, file),
    [
      `export const ACME_TOOL_NAMES = [`,
      ...opts.declared.map((n) => `  "${n}",`),
      `] as const;`,
      ``,
      `export function registerAcmeTools(reg: (...args: never[]) => void): void {`,
      registrations.replaceAll("reg(", "(reg as unknown as (...a: unknown[]) => void)("),
      `}`,
      opts.guard === true ? `if (import.meta.main) { /* bootstrap */ }` : ``,
      ``,
    ].join("\n"),
    "utf8",
  );
  return root;
}

/**
 * The same files under a new root: a module already imported from the old one keeps the list it
 * was loaded with, so what a rewrite left behind is read from a copy.
 */
function copyOf(root: string): string {
  const copy = mkdtempSync(join(tmpdir(), "toolnames-"));
  roots.push(copy);
  cpSync(root, copy, { recursive: true });
  return copy;
}

/**
 * A repo-shaped fixture with an empty connector directory per id, and the ids in the order the
 * filesystem lists them — the order the drift check walks, which is the filesystem's, not sorted.
 * Removed after the test.
 */
function connectorDirs(...ids: readonly string[]): { root: string; order: string[] } {
  const root = mkdtempSync(join(tmpdir(), "toolnames-"));
  roots.push(root);
  for (const id of ids) {
    mkdirSync(join(root, "connectors", id, "src"), { recursive: true });
  }
  return { root, order: readdirSync(join(root, "connectors")) };
}

/** A connector `tools.ts` declaring `x_list`, followed by `body`. */
function writeTools(root: string, id: string, body: string): void {
  writeFileSync(
    join(root, "connectors", id, "src", "tools.ts"),
    `export const X_TOOL_NAMES = [\n  "x_list",\n] as const;\n${body}\n`,
    "utf8",
  );
}

describe("findToolNamesDrift", () => {
  // The trap this repo has been bitten by: a gate reporting "ok" because it
  // examined nothing looks exactly like one that passed.
  test("this repo's declarations agree with what its connectors register", async () => {
    const report = await compareToolNames(ROOT);
    expect(report.drift).toEqual([]);
    expect(report.unchecked).toEqual([]);
    // Every connector is accounted for, and most have a list: "ok" is not said about nothing.
    const dirs = readdirSync(join(ROOT, "connectors"), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    expect([...report.compared, ...report.withoutList].sort()).toEqual(dirs.sort());
    expect(report.compared.length).toBeGreaterThan(90);
  });

  test("reports a connector whose declaration is missing a tool", async () => {
    const root = fixture({ declared: ["acme_list"], registered: ["acme_list", "acme_get"] });
    expect(await findToolNamesDrift(root)).toEqual([
      {
        connector: "acme",
        file: join(root, "connectors", "acme", "src", "tools.ts"),
        constant: "ACME_TOOL_NAMES",
        declared: ["acme_list"],
        registered: ["acme_list", "acme_get"],
      },
    ]);
  });

  test("reports a declaration in the wrong ORDER, not just the wrong set", async () => {
    // Several connectors' own tests assert the order, so a reordered constant
    // is drift even though the set matches.
    const root = fixture({
      declared: ["acme_get", "acme_list"],
      registered: ["acme_list", "acme_get"],
    });
    expect(await findToolNamesDrift(root)).toHaveLength(1);
  });

  test("reports nothing when the declaration already matches", async () => {
    const root = fixture({ declared: ["acme_list"], registered: ["acme_list"] });
    expect(await findToolNamesDrift(root)).toEqual([]);
  });

  test("ignores a stray file beside the connector directories", async () => {
    const root = fixture({ declared: ["acme_list"], registered: ["acme_list", "acme_get"] });
    // A file, not a directory: there is no connector here to import.
    writeFileSync(join(root, "connectors", "README.md"), "# connectors\n", "utf8");
    expect((await findToolNamesDrift(root)).map((d) => d.connector)).toEqual(["acme"]);
  });

  test("skips an entry point that would start a transport on import", async () => {
    // An unguarded `server.ts` connects stdio at module scope; importing it to
    // read its tool names would open a real transport in the test process.
    const root = fixture({
      declared: ["acme_list"],
      registered: ["acme_list", "acme_get"],
      file: "server.ts",
    });
    const report = await compareToolNames(root);
    expect(report.drift).toEqual([]);
    expect(report.compared).toEqual([]);
    expect(report.unchecked.map((u) => u.connector)).toEqual(["acme"]);
  });

  test("reads a guarded server.ts, which is safe to import", async () => {
    const root = fixture({
      declared: ["acme_list"],
      registered: ["acme_list", "acme_get"],
      file: "server.ts",
      guard: true,
    });
    expect(await findToolNamesDrift(root)).toHaveLength(1);
  });

  test("reports drift across several connectors in directory order", async () => {
    const { root, order } = connectorDirs("one", "two", "three");
    for (const id of order) {
      writeTools(
        root,
        id,
        `export function registerXTools(reg: (...a: unknown[]) => void): void {\n  reg("x_get", "Describes x_get.", {}, async () => ({ content: [] }));\n}`,
      );
    }
    expect((await findToolNamesDrift(root)).map((d) => d.connector)).toEqual(order);
  });

  test("a connector that fails to load is reported as the first such in directory order", async () => {
    // The connector modules load together, so the first load to FAIL need not be the first in
    // directory order. Here the earlier connector fails LATER, and it must still be the one
    // reported: which error the check throws must not depend on how the loads interleave.
    const { root, order } = connectorDirs("one", "two");
    const [first, second] = order;
    if (first === undefined || second === undefined) {
      throw new Error(`expected two connector directories, saw ${String(order.length)}`);
    }
    writeTools(root, first, `await Bun.sleep(50);\nthrow new Error("${first} failed to load");`);
    writeTools(root, second, `throw new Error("${second} failed to load");`);
    await expect(findToolNamesDrift(root)).rejects.toThrow(`${first} failed to load`);
  });
});

describe("connectors the check used to pass over", () => {
  /** A one-connector fixture whose modules are written out by the test. */
  function modules(files: Record<string, string>): string {
    const { root } = connectorDirs("acme");
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(root, "connectors", "acme", "src", name), text, "utf8");
    }
    return root;
  }
  const registers = (name: string, tool: string, params = "reg"): string =>
    `export function ${name}(${params}) {\n  reg("${tool}", "Describes.", {}, async () => ({ content: [] }));\n}\n`;
  const driftOf = async (root: string): Promise<unknown[]> =>
    (await findToolNamesDrift(root)).map((d) => [d.declared, d.registered]);
  const stale = [[["acme_get"], ["acme_list"]]];

  test("a stale list Biome has put on one line", async () => {
    const root = modules({
      "tools.ts": `export const ACME_TOOL_NAMES = ["acme_get"] as const;\n${registers("registerAcmeTools", "acme_list")}`,
    });
    expect(await driftOf(root)).toEqual(stale);
    expect(await syncToolNames(root)).toEqual(["acme"]);
    expect(await driftOf(copyOf(root))).toEqual([]);
  });

  test("a registrar with a digit in its name", async () => {
    const root = modules({
      "tools.ts": `export const ACME_TOOL_NAMES = ["acme_get"] as const;\n${registers("registerAcme2Tools", "acme_list")}`,
    });
    expect(await driftOf(root)).toEqual(stale);
  });

  test("a registrar that takes an injected client", async () => {
    const root = modules({
      "tools.ts": `export const ACME_TOOL_NAMES = ["acme_get"] as const;\n${registers("registerAcmeTools", "acme_list", "reg, client, mailer")}`,
    });
    expect(await driftOf(root)).toEqual(stale);
  });

  test("a list in tools.ts whose registrar is in a guarded server.ts", async () => {
    const root = modules({
      "tools.ts": `export const ACME_TOOL_NAMES = ["acme_get"] as const;\n`,
      "server.ts": `${registers("registerAcmeTools", "acme_list")}if (import.meta.main) { /* bootstrap */ }\n`,
    });
    expect(await driftOf(root)).toEqual(stale);
  });

  test("a stale derived list is reported and left for a person", async () => {
    const text = `const kinds = ["get"];\nexport const ACME_TOOL_NAMES = kinds.map((k) => \`acme_\${k}\`);\n${registers("registerAcmeTools", "acme_list")}`;
    const root = modules({ "tools.ts": text });
    expect(await driftOf(root)).toEqual(stale);
    expect(await syncToolNames(root)).toEqual([]);
    expect(readFileSync(join(root, "connectors", "acme", "src", "tools.ts"), "utf8")).toBe(text);
    // Neither command sends the person to one that would change nothing, or calls it in sync.
    for (const argv of [["--check"], []]) {
      const out: string[] = [];
      const code = await main(argv, root, (t) => {
        out.push(t);
      });
      expect(code).toBe(1);
      expect(out.join("")).toContain("acme (ACME_TOOL_NAMES) is not a plain list of strings");
      expect(out.join("")).not.toContain("run `bun run sync:tool-names`");
      expect(out.join("")).not.toContain("already in sync");
    }
  });

  test("a list that server.ts exports again from tools.ts is one list", async () => {
    const root = modules({
      "tools.ts": `export const ACME_TOOL_NAMES = ["acme_get"] as const;\n`,
      "server.ts": `export { ACME_TOOL_NAMES } from "./tools.ts";\n${registers("registerAcmeTools", "acme_list")}if (import.meta.main) { /* bootstrap */ }\n`,
    });
    expect(await driftOf(root)).toEqual(stale);
  });

  test("two lists of one name in two modules are still refused", async () => {
    const root = modules({
      "tools.ts": `export const ACME_TOOL_NAMES = ["acme_get"] as const;\n`,
      "server.ts": `export const ACME_TOOL_NAMES = ["acme_get"] as const;\n${registers("registerAcmeTools", "acme_get")}if (import.meta.main) { /* bootstrap */ }\n`,
    });
    const { unchecked } = await compareToolNames(root);
    expect(unchecked.map((u) => u.reason)).toEqual([
      "it exports more than one list (ACME_TOOL_NAMES, ACME_TOOL_NAMES)",
    ]);
  });

  test("a list that no longer fits one line is written on several", async () => {
    const names = Array.from({ length: 8 }, (_, i) => `acme_quite_long_name_${String(i)}`);
    const root = modules({
      "tools.ts": `export const ACME_TOOL_NAMES = ["acme_get"] as const;\nexport function registerAcmeTools(reg) {\n  for (const n of ${JSON.stringify(names)}) reg(n, "Describes.", {}, async () => ({ content: [] }));\n}\n`,
    });
    expect(await syncToolNames(root)).toEqual(["acme"]);
    const written = readFileSync(join(root, "connectors", "acme", "src", "tools.ts"), "utf8");
    expect(written).toContain(
      `export const ACME_TOOL_NAMES = [\n${names.map((n) => `  "${n}",\n`).join("")}] as const;`,
    );
  });

  test.each([
    [
      "no registrar",
      `export const ACME_TOOL_NAMES = ["acme_get"] as const;\n`,
      "no register…Tools function",
    ],
    [
      "a registrar that refuses",
      `export const ACME_TOOL_NAMES = ["acme_get"] as const;\nexport function registerAcmeTools() { throw new Error("ACME_URL is not set"); }\n`,
      "ACME_URL is not set",
    ],
    [
      "two exported lists",
      `export const ACME_TOOL_NAMES = ["acme_get"] as const;\nexport const AUX_TOOL_NAMES = ["acme_aux"] as const;\n`,
      "more than one list (ACME_TOOL_NAMES, AUX_TOOL_NAMES)",
    ],
    [
      "a value that is not a list",
      `export const ACME_TOOL_NAMES = "acme_get";\n`,
      "ACME_TOOL_NAMES is not a list",
    ],
  ])("--check fails on %s, naming the connector and the reason", async (_what, text, reason) => {
    const out: string[] = [];
    const code = await main(["--check"], modules({ "tools.ts": text }), (t) => {
      out.push(t);
    });
    expect(code).toBe(1);
    expect(out).toHaveLength(2);
    expect(out[0]).toStartWith("::error::acme was not compared: ");
    expect(out[0]).toContain(reason);
    expect(out[1]).toBe("tool names: 0 compared\n");
  });

  test("--check names a connector that has no list, and does not fail on it", async () => {
    const out: string[] = [];
    const root = modules({ "tools.ts": registers("registerAcmeTools", "acme_list") });
    const code = await main(["--check"], root, (t) => {
      out.push(t);
    });
    expect([code, out]).toEqual([0, ["tool names: ok, 0 compared; no list: acme\n"]]);
  });
});

describe("a list declared in another module under src/", () => {
  /** A connector whose `tools.ts` only re-exports a list and registrar written below it. */
  function split(declared: readonly string[]): { root: string; names: string } {
    const root = mkdtempSync(join(tmpdir(), "toolnames-"));
    roots.push(root);
    const src = join(root, "connectors", "acme", "src");
    mkdirSync(join(src, "tools"), { recursive: true });
    const names = join(src, "tools", "names.ts");
    writeFileSync(
      names,
      `export const ACME_TOOL_NAMES = [\n${declared.map((n) => `  "${n}",\n`).join("")}] as const;\n`,
      "utf8",
    );
    writeFileSync(
      join(src, "tools.ts"),
      [
        `export { ACME_TOOL_NAMES } from "./tools/names.ts";`,
        `export function registerAcmeTools(reg: (...a: unknown[]) => void): void {`,
        `  reg("acme_list", "Lists.", {}, async () => ({ content: [] }));`,
        `}`,
        ``,
      ].join("\n"),
      "utf8",
    );
    return { root, names };
  }

  test("is checked, and rewritten where it is written", async () => {
    const { root, names } = split(["acme_get"]);
    expect((await findToolNamesDrift(root)).map((d) => d.file)).toEqual([names]);
    expect(await syncToolNames(root)).toEqual(["acme"]);
    expect(readFileSync(names, "utf8")).toBe(
      'export const ACME_TOOL_NAMES = ["acme_list"] as const;\n',
    );
  });

  test("is the one the registrar exports, not another list a module keeps for itself", async () => {
    const { root, names } = split(["acme_get"]);
    // Beside the exported list and in a module that sorts before it: neither is the registrar's.
    const aside = 'export const AUX_TOOL_NAMES = [\n  "acme_aux",\n] as const;\n';
    const helper = join(root, "connectors", "acme", "src", "tools", "a-helper.ts");
    writeFileSync(helper, aside, "utf8");
    writeFileSync(names, aside + readFileSync(names, "utf8"), "utf8");

    expect((await findToolNamesDrift(root)).map((d) => [d.file, d.constant, d.declared])).toEqual([
      [names, "ACME_TOOL_NAMES", ["acme_get"]],
    ]);
    expect(await syncToolNames(root)).toEqual(["acme"]);
    expect(readFileSync(helper, "utf8")).toBe(aside);
    expect(readFileSync(names, "utf8")).toBe(
      `${aside}export const ACME_TOOL_NAMES = ["acme_list"] as const;\n`,
    );
  });

  test("is left alone when the registrar does not export it", async () => {
    const { root, names } = split(["acme_get"]);
    const tools = join(root, "connectors", "acme", "src", "tools.ts");
    writeFileSync(tools, readFileSync(tools, "utf8").replace(/^export \{.*\n/, ""), "utf8");
    const before = readFileSync(names, "utf8");
    expect((await compareToolNames(root)).unchecked).toEqual([
      {
        connector: "acme",
        reason: "its *_TOOL_NAMES list is not exported by src/tools.ts or a guarded src/server.ts",
      },
    ]);
    expect(await syncToolNames(root)).toEqual([]);
    expect(readFileSync(names, "utf8")).toBe(before);
  });
});

describe("syncToolNames", () => {
  test("rewrites the stale declaration in registration order", async () => {
    const root = fixture({ declared: ["acme_list"], registered: ["acme_list", "acme_get"] });
    expect(await syncToolNames(root)).toEqual(["acme"]);
    const src = readFileSync(join(root, "connectors", "acme", "src", "tools.ts"), "utf8");
    expect(src).toContain('export const ACME_TOOL_NAMES = ["acme_list", "acme_get"] as const;');
    expect(await findToolNamesDrift(copyOf(root))).toEqual([]);
  });

  test("leaves an already-correct declaration alone", async () => {
    const root = fixture({ declared: ["acme_list"], registered: ["acme_list"] });
    const path = join(root, "connectors", "acme", "src", "tools.ts");
    const before = readFileSync(path, "utf8");
    expect(await syncToolNames(root)).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe(before);
  });
});

describe("main (the script's two modes)", () => {
  /** Run the script against a one-connector fixture; return its exit code, output and file. */
  async function run(
    argv: readonly string[],
    opts: { declared: readonly string[]; registered: readonly string[] },
  ): Promise<{ code: number; out: string[]; file: string; before: string }> {
    const root = fixture(opts);
    const file = join(root, "connectors", "acme", "src", "tools.ts");
    const before = readFileSync(file, "utf8");
    const out: string[] = [];
    const code = await main(argv, root, (text) => {
      out.push(text);
    });
    return { code, out, file, before };
  }

  test("--check names each drifted connector, rewrites nothing, and exits 1", async () => {
    const r = await run(["bun", "sync-tool-names.ts", "--check"], {
      declared: ["acme_list"],
      registered: ["acme_list", "acme_get"],
    });
    expect(r.code).toBe(1);
    expect(r.out).toEqual([
      `::error file=${r.file}::acme declares [acme_list] but registers [acme_list, acme_get]\n`,
      "tool names: 1 out of date — run `bun run sync:tool-names`\n",
      "tool names: 1 compared\n",
    ]);
    expect(readFileSync(r.file, "utf8")).toBe(r.before);
  });

  test("--check on declarations in step reports ok and exits 0", async () => {
    const r = await run(["--check"], { declared: ["acme_list"], registered: ["acme_list"] });
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["tool names: ok, 1 compared\n"]);
  });

  test("without --check it rewrites the drifted declaration and names it", async () => {
    const r = await run(["bun", "sync-tool-names.ts"], {
      declared: ["acme_list"],
      registered: ["acme_list", "acme_get"],
    });
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["tool names: updated acme\n"]);
    expect(readFileSync(r.file, "utf8")).toContain(
      'export const ACME_TOOL_NAMES = ["acme_list", "acme_get"] as const;',
    );
  });

  test("without --check on declarations in step says so and leaves the file alone", async () => {
    const r = await run([], { declared: ["acme_list"], registered: ["acme_list"] });
    expect(r.code).toBe(0);
    expect(r.out).toEqual(["tool names: already in sync\n"]);
    expect(readFileSync(r.file, "utf8")).toBe(r.before);
  });

  test("with no root or writer given, --check examines this repository and reports on stdout", async () => {
    // `bun run audit:tool-names` is exactly this call: the default root is the repository and the
    // default writer is process.stdout, which is swapped for an in-memory stream to read it back.
    let code: number | undefined;
    const stdio = await bootOverStubbedStdio(async () => {
      code = await main(["bun", "sync-tool-names.ts", "--check"]);
    });
    expect(code).toBe(0);
    expect(String(stdio.fromServer.read())).toMatch(/^tool names: ok, \d+ compared; no list: /);
  });
});
