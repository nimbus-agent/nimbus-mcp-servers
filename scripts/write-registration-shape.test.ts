/**
 * Every write registration is in a shape the gateway's write scan can read.
 *
 * The gateway builds its write manifest by reading this package's source
 * (`packages/gateway/src/connectors/testing/connector-write-registrations/scan.ts` in
 * nimbus-agent/Nimbus), and its generator refuses to write the manifest while the scan reports a
 * registration it cannot follow. Connectors 0.30.0 shipped two such shapes, found only when the
 * gateway took the release: the four `gcp_recommendation_mark_*` tools registered in a loop, their
 * ids read from a table, and the `azure` and `gcp` cost modules handed the registrar as a positional
 * argument. So, in every connector source file:
 *
 * - a `registerWriteTool(` call names its tool id as a string literal or a helper's parameter
 *   (which the scan follows to the helper's call sites), never a property read such as `mark.tool`, and
 * - a `mutates:` action type is a string literal (or a helper's parameter, in shorthand), and
 * - `registerWriteTool` is passed to another function only inside an object (`{ registerWriteTool }`,
 *   as `aws` does), never as a positional argument.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

/** The text with line and block comments blanked, so a comment's example is not read as code. */
function withoutComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, "");
}

const lineOf = (text: string, at: number): number => text.slice(0, at).split("\n").length;

/** The places in `text` where a write registration is in a shape the gateway's scan cannot follow. */
export function unreadableWriteRegistrations(text: string): string[] {
  const code = withoutComments(text);
  const found: string[] = [];
  // A bare name is a helper's parameter, which the scan follows to the helper's call sites.
  for (const m of code.matchAll(/\bregisterWriteTool\(\s*([^\s,][^,]*),/g)) {
    const id = (m[1] ?? "").trim();
    if (!id.startsWith('"') && !/^[A-Za-z_$][\w$]*$/.test(id))
      found.push(
        `line ${lineOf(code, m.index)}: the tool id is neither a string literal nor a name`,
      );
  }
  // A computed action type (`mutates: `gcp.${x}``) is a declaration the scan cannot tie to a tool.
  // A literal passes, and so does a bare name (a helper's parameter, or its `string` type).
  for (const m of code.matchAll(/\bmutates:\s*([^,})\n]*)/g)) {
    const value = (m[1] ?? "").trim();
    if (!/^"[^"]*"$/.test(value) && !/^[A-Za-z_$][\w$]*$/.test(value))
      found.push(`line ${lineOf(code, m.index)}: the mutates value is not a string literal`);
  }
  for (const m of code.matchAll(/\(\s*(?:[\w.]+\s*,\s*)*registerWriteTool\s*[,)]/g)) {
    found.push(`line ${lineOf(code, m.index)}: the registrar is passed as a positional argument`);
  }
  return found;
}

describe("write registrations the gateway's scan can read", () => {
  test("the check itself: a literal id and an object-passed registrar pass; the two 0.30.0 shapes fail", () => {
    expect(
      unreadableWriteRegistrations('registerWriteTool(\n  "gcp_budget_delete",\n  config,'),
    ).toEqual([]);
    expect(
      unreadableWriteRegistrations("registerAwsCostTools({ reg, registerWriteTool, run });"),
    ).toEqual([]);
    expect(unreadableWriteRegistrations("registerWriteTool(mark.tool, config, d, s, h);")).toEqual([
      "line 1: the tool id is neither a string literal nor a name",
    ]);
    expect(unreadableWriteRegistrations("registerGcpCostTools(reg, registerWriteTool);")).toEqual([
      "line 1: the registrar is passed as a positional argument",
    ]);
    expect(
      unreadableWriteRegistrations('// registerWriteTool(id.x, ...)\nregisterWriteTool("x",'),
    ).toEqual([]);
    expect(unreadableWriteRegistrations("registerWriteTool(name, cfg, d, s, h);")).toEqual([]);
    expect(
      unreadableWriteRegistrations('{ mutates: "gcp.budget.delete", recoverable: false }'),
    ).toEqual([]);
    expect(unreadableWriteRegistrations("const w = (mutates: string) => ({ mutates });")).toEqual(
      [],
    );
    expect(unreadableWriteRegistrations("{ mutates: `gcp.recommendation.mark` }")).toEqual([
      "line 1: the mutates value is not a string literal",
    ]);
    expect(unreadableWriteRegistrations("{ mutates: mark.action }")).toEqual([
      "line 1: the mutates value is not a string literal",
    ]);
  });

  test("every connector source file", () => {
    const files = sourceFiles(join(ROOT, "connectors"));
    // A scan that found nothing to check must fail, not pass.
    expect(files.length).toBeGreaterThan(100);
    const problems = files.flatMap((f) =>
      unreadableWriteRegistrations(readFileSync(f, "utf8")).map(
        (p) => `${relative(ROOT, f).replaceAll("\\", "/")} ${p}`,
      ),
    );
    expect(problems).toEqual([]);
  });
});
