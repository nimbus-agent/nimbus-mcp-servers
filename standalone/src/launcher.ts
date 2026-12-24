import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Connector ids are directory names: lowercase letters, digits and hyphens only. */
const ID_RE = /^[a-z0-9-]+$/;

/**
 * Whether the line that opened a brace opened the argument of a call: `runKit({`, `run(server, {`.
 * An import list, a returned or unpacked object and a function's own parameters are no such thing.
 */
function opensCallArgument(opener = ""): boolean {
  return /\w\(/.test(opener) && !/\bfunction\b/.test(opener);
}

/**
 * Does this source register a write tool?
 *
 * A registration CALL, or the registrar handed to a shared kit — not a bare substring, which the
 * registrar's own `const registerWriteTool = ...` would satisfy even with nothing registered, and
 * not its name alone on a line of an import or of a returned object, which only carries it around.
 *
 * The ONE copy. `audit:connector-consent` (scripts/check-connector-consent.ts) imports it rather
 * than keeping a twin, so the launcher's runtime verdict and the audit's static one cannot drift.
 * They had: the audit's twin learned to tolerate a carriage return (below) and this copy never did.
 *
 * Deliberately NOT a regular expression. The previous pattern was
 * `^\s*register[A-Za-z]*WriteTool\(` under `/m`, and it drew two rounds of ReDoS reports. The
 * first was real: `\s` matches a newline, so under `/m` a run of n newlines gave n start
 * positions each able to consume the whole run — quadratic, measured at 21s for 128k newlines.
 * Narrowing the class to horizontal whitespace made it linear, and bounding the star to
 * `{0,40}` kept it linear, but `typescript:S8786` reported both: a star immediately followed by
 * a literal built from the same character class is the shape the rule looks for, bounded or not,
 * and the shape is worth avoiding even where this engine happens not to backtrack.
 *
 * Scanning line by line removes the construct rather than arguing with the analyser. Each line is
 * bounded work, no star sits next to an overlapping literal, and what a line must look like is
 * unchanged: the trailing-comma form still requires the comma to end the line. What that form also
 * needs is the brace it stands in, so the scan keeps the lines whose brace is still open.
 */
export function registersWriteTool(src: string): boolean {
  // The lines whose brace is still open, innermost last.
  const open: string[] = [];
  for (const line of src.split("\n")) {
    // trim(), not trimStart(): the equality below is exact, and a CRLF checkout leaves a trailing
    // carriage return that breaks it. Observed in the consent audit on the first run of this repo
    // on its own, before .gitattributes existed: it reported imap and protonmail as declaring
    // ungated writes while both register through the kit, on a line reading `registerWriteTool,`
    // plus a CR. That failed SAFE (a false finding there, a false refusal here — never a false
    // green), but a verdict that depends on the checkout's line endings is waiting to be wrong.
    const t = line.trim();
    if (t.startsWith("}")) open.pop();
    if (t.endsWith("{")) open.push(t);
    if (t === "registerWriteTool," && opensCallArgument(open.at(-1))) return true;
    if (!t.startsWith("register")) continue;
    const at = t.indexOf("WriteTool(");
    if (at < 0) continue;
    // Everything between `register` and `WriteTool(` must be letters, so `registerFoo.WriteTool(`
    // does not count. Anchored at BOTH ends with nothing following, so it carries none of the
    // ambiguity the old pattern did.
    if (/^[A-Za-z]*$/.test(t.slice("register".length, at))) return true;
  }
  return false;
}

/**
 * The directory holding the 101 connector packages.
 *
 * `standalone/src/` -> repo root -> `connectors/`. This used to be just `../..`, back when the
 * connectors sat directly at the repo root alongside `shared/` and `standalone/` — 97 top-level
 * entries, which is why they were nested.
 */
function connectorsDir(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "connectors");
}

/**
 * Resolve a connector id to its server entrypoint.
 *
 * The id is validated against a strict allow-list BEFORE being joined into a path. A separator or
 * `..` would otherwise let the id escape the connectors directory and import an arbitrary module.
 */
export function resolveConnectorEntry(id: string, root: string = connectorsDir()): string {
  if (!ID_RE.test(id)) {
    throw new Error(
      `invalid connector id ${JSON.stringify(id)}: expected only lowercase letters, digits and hyphens`,
    );
  }
  return join(root, id, "src", "server.ts");
}

export type Eligibility =
  | { readonly eligible: true; readonly reason: "no-writes" | "hardened" }
  | { readonly eligible: false; readonly reason: string };

/**
 * Every source file of a connector, joined. A write tool may be registered in `server.ts`, in
 * `tools.ts` or in any module below `src/`, so reading fewer files would refuse a connector that IS
 * hardened. Test files are left out: a registration there gates nothing that ships. A source folder
 * that cannot be read yields nothing, which refuses.
 */
function connectorSource(dir: string): string {
  const src = join(dir, "src");
  try {
    return readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
      .map((file) => readFileSync(join(src, file), "utf8"))
      .join("\n");
  } catch {
    return "";
  }
}

/**
 * Whether a connector may run STANDALONE.
 *
 * Derived, never curated. A connector qualifies when it declares no mutating capability at all, or
 * when its write tools have been routed through the consent kit. Anything else would expose
 * ungated destructive tools the moment it started outside the gateway — the exact outcome this
 * whole subsystem exists to prevent — so the launcher refuses to start it.
 *
 * `hitlRequired` is the AUTHORITATIVE signal, and deliberately the only one. It is authored per
 * connector and transport independent: ten connectors mutate through a CLI, the filesystem or a
 * mail protocol, where no scan of the source could see them.
 *
 * Scanning for a mutating HTTP verb was tried here and REMOVED. It cannot decide this question in
 * either direction: seven read-only connectors POST for GraphQL queries, filter endpoints, OAuth
 * token exchange and login (dagster, google-photos, prefect, ramp, snyk, superset, wiz), so the
 * verb wrongly refused all seven; and it is blind to the ten that never issue an HTTP request at
 * all. A connector that mutates without declaring it is a CONNECTOR BUG, caught at authoring time
 * by `registerWriteTool` and its audit — not by a runtime heuristic that provably cannot tell.
 *
 * An unreadable manifest is treated as declaring a write. The cost is refusing one connector that
 * might have been fine; the alternative is starting one that is not.
 */
export function standaloneEligibility(
  id: string,
  // Injectable root so a test can point at a fixture. Tests previously used a real connector as
  // their "unmigrated" example and broke the moment it was migrated — a test whose meaning depends
  // on unrelated work is a test that will lie eventually.
  root: string = connectorsDir(),
): Eligibility {
  const dir = join(root, id);
  let declaresWrite: boolean;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, "nimbus.extension.json"), "utf8"));
    const hitl =
      typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>)["hitlRequired"]
        : undefined;
    declaresWrite = Array.isArray(hitl) && hitl.some((h) => h === "write" || h === "delete");
  } catch {
    declaresWrite = true;
  }
  if (!declaresWrite) return { eligible: true, reason: "no-writes" };

  if (registersWriteTool(connectorSource(dir))) {
    return { eligible: true, reason: "hardened" };
  }

  return {
    eligible: false,
    reason:
      `${id} declares write or delete tools in its manifest that have not been routed through ` +
      "the consent kit, " +
      "so running it standalone would expose ungated mutations. Run it through the Nimbus " +
      "gateway, which gates them, until this connector is migrated.",
  };
}

/**
 * The ids this package can start, sorted. A directory counts when it has the entry point the
 * launcher would import, the same test the consent audit uses, so the list cannot name an id that
 * `nimbus-connector <id>` then calls unknown.
 */
export function listConnectorIds(root: string = connectorsDir()): string[] {
  return readdirSync(root)
    .filter((id) => ID_RE.test(id) && existsSync(resolveConnectorEntry(id, root)))
    .sort((a, b) => a.localeCompare(b));
}

const USAGE = `usage: nimbus-connector <connector-id>

Starts one connector as an MCP server over stdio.

  --list       print every connector id, one per line
  --version    print the package version
  --help       print this text

Credentials come from environment variables. Setup for each MCP client:
https://github.com/nimbus-agent/nimbus-mcp-servers#readme
`;

/** The version of the package this launcher was installed from. */
export function packageVersion(): string {
  const manifest = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "package.json");
  const parsed = JSON.parse(readFileSync(manifest, "utf8")) as { version?: unknown };
  return typeof parsed.version === "string" ? parsed.version : "unknown";
}

/** How a connector entrypoint is loaded. Injectable so tests need not import a real stdio server. */
export type ConnectorImporter = (entry: string) => Promise<{
  startConnector?: (() => Promise<void>) | undefined;
}>;

/**
 * Start one connector standalone.
 *
 * Deliberately does NOT call `setConnectorMode("standalone")`. Standalone is the DEFAULT, so
 * asserting it here would add a second production caller — which the `audit:connector-consent`
 * gate forbids — while changing nothing. Do not "fix" this omission.
 */
export async function runStandalone(
  argv: readonly string[],
  importConnector: ConnectorImporter = (entry) => import(entry),
  // Injectable for the same reason as standaloneEligibility's root: every real connector is
  // migrated, so only a fixture can show the refusal path end to end.
  root: string = connectorsDir(),
): Promise<number> {
  const id = argv[0];
  if (id === undefined) {
    process.stderr.write(USAGE);
    return 2;
  }
  // Matched before `resolveConnectorEntry`: the id pattern allows a leading hyphen, so it would take
  // each for the id of a connector that does not exist. A request for help wins wherever it stands,
  // so `nimbus-connector github --help` prints the usage and does not start a server that waits
  // on stdin.
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (id === "--version") {
    process.stdout.write(`${packageVersion()}\n`);
    return 0;
  }
  if (id === "--list") {
    process.stdout.write(`${listConnectorIds(root).join("\n")}\n`);
    return 0;
  }
  let entry: string;
  try {
    entry = resolveConnectorEntry(id, root);
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    return 2;
  }
  if (!existsSync(entry)) {
    process.stderr.write(`unknown connector ${JSON.stringify(id)}; --list prints every id\n`);
    return 2;
  }

  const verdict = standaloneEligibility(id, root);
  if (!verdict.eligible) {
    process.stderr.write(`${verdict.reason}\n`);
    return 3;
  }

  // A connector takes no argument: its settings are environment variables. Said, not refused: a
  // client configuration that passes one (`--stdio` is common) worked before and still does.
  if (argv.length > 1) {
    process.stderr.write(
      `nimbus-connector: ignoring ${argv
        .slice(1)
        .map((a) => JSON.stringify(a))
        .join(" ")}; a connector takes no arguments\n`,
    );
  }

  try {
    const mod = await importConnector(entry);
    // Mirrors run-bundled-connector.ts: most connectors connect their transport at module scope,
    // ten guard on import.meta.main and export startConnector() instead.
    await mod.startConnector?.();
  } catch (e) {
    process.stderr.write(startFailure(id, e));
    return 1;
  }
  return 0;
}

/**
 * What a connector that failed while starting says on stderr.
 *
 * The reason comes first, on a line of its own: a client shows "failed to start" and a person
 * reads the first line. A plain `Error` is a refusal the connector worded itself (a variable that
 * is not set, a write scope that cannot be parsed), so its message is the whole story. Anything
 * else is a fault nobody worded, and its stack follows for the bug report.
 */
function startFailure(id: string, e: unknown): string {
  const reason = e instanceof Error ? e.message : String(e);
  const line = `nimbus-connector ${id}: failed to start: ${reason}\n`;
  const worded = e instanceof Error && e.constructor === Error;
  return worded || !(e instanceof Error) || e.stack === undefined ? line : `${line}${e.stack}\n`;
}
