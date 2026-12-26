/** Discover every connector's registrar, and capture what it registers. */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CapturedTools, captureTools } from "../connector-tool-harness.ts";
import { fixtureFor, type ParsableSchema } from "../tool-arg-fixture.ts";
import { ARG_OVERRIDES } from "./arg-overrides.ts";
import { NEEDS_COLLABORATORS } from "./exceptions.ts";

export const ROOT = join(fileURLToPath(import.meta.url), "..", "..", "..");
const CONNECTORS = join(ROOT, "connectors");

interface ConnectorToolSurface {
  readonly id: string;
  readonly register: (reg: never) => void;
  readonly declaredNames: readonly string[] | undefined;
}

export function connectorIds(): string[] {
  return readdirSync(CONNECTORS, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Load a connector's `tools.ts` and pick out its registrar.
 *
 * Only the single-argument form is taken. The connectors whose registrar also
 * needs the live MCP server (the ones with consent-gated write tools) build
 * their registrar from it, so they cannot be driven by a bare `reg` and are
 * covered by their own tests instead.
 */
async function loadSurface(id: string): Promise<ConnectorToolSurface | undefined> {
  if (NEEDS_COLLABORATORS.has(id)) {
    return undefined;
  }
  const mod = await importToolModule(id);
  if (mod === undefined) {
    return undefined;
  }
  const entry = registrarOf(mod);
  if (entry === undefined) {
    return undefined;
  }
  const names = Object.entries(mod).find(([name]) => name.endsWith("_TOOL_NAMES"))?.[1];
  return {
    id,
    register: entry[1] as (reg: never) => void,
    declaredNames: Array.isArray(names) ? (names as string[]) : undefined,
  };
}

function registrarOf(mod: Record<string, unknown>): [string, unknown] | undefined {
  return Object.entries(mod).find(
    ([name, value]) =>
      /^register[A-Za-z]+Tools$/.test(name) &&
      typeof value === "function" &&
      (value.length === 1 || value.length === 2),
  );
}

/**
 * Import the module holding a connector's registrar: `src/tools.ts` when it exports
 * one, otherwise `src/server.ts` — but only when that entry point guards its
 * bootstrap behind `import.meta.main`.
 *
 * The guard is the whole condition. Ten connectors export their registrar from
 * `server.ts` and start the transport only when run directly, so importing them
 * is safe and they need no refactoring to be covered. Importing an UNGUARDED
 * entry point would open a real stdio transport inside the test process, which
 * is exactly why those files were unreachable from a test in the first place.
 */
async function importToolModule(id: string): Promise<Record<string, unknown> | undefined> {
  const tools = join(CONNECTORS, id, "src", "tools.ts");
  if (existsSync(tools)) {
    try {
      const mod = (await import(tools)) as Record<string, unknown>;
      // Workday's `tools.ts` holds only the names; its registrar is in `server.ts`.
      if (registrarOf(mod) !== undefined) return mod;
    } catch {
      return undefined;
    }
  }
  const server = join(CONNECTORS, id, "src", "server.ts");
  if (!existsSync(server) || !readFileSync(server, "utf8").includes("import.meta.main")) {
    return undefined;
  }
  try {
    return (await import(server)) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export const surfaces: ConnectorToolSurface[] = [];
for (const id of connectorIds()) {
  const surface = await loadSurface(id);
  if (surface !== undefined) {
    surfaces.push(surface);
  }
}

/**
 * Configuration a connector reads while REGISTERING rather than while handling
 * a call, with the value to register under.
 *
 * Obsidian resolves its vault list up front so a tool cannot be registered
 * against a path the operator never granted. That is a deliberate design, but
 * it means the connector cannot be captured at all without the variable — not
 * that it has no tools.
 */
const REGISTRATION_ENV = new Map<string, Record<string, string>>([
  ["obsidian", { OBSIDIAN_VAULT_PATHS_JSON: '["/tmp/nimbus-contract-vault"]' }],
  // Google Calendar registers its writes only for a token holding a calendar write scope.
  ["google-calendar", { GOOGLE_OAUTH_SCOPES: "https://www.googleapis.com/auth/calendar" }],
  // Gmail registers thread archiving only for a token that may modify mail.
  ["gmail", { GOOGLE_OAUTH_SCOPES: "https://www.googleapis.com/auth/gmail.modify" }],
]);

/** Runs `register` with the configuration connector `id` reads while registering. */
export function withRegistrationEnv<T>(id: string, register: () => T): T {
  const setup = REGISTRATION_ENV.get(id);
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(setup ?? {})) {
    saved.set(key, process.env[key]);
    process.env[key] = value;
  }
  try {
    return register();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

export function capture(surface: ConnectorToolSurface): CapturedTools {
  return withRegistrationEnv(surface.id, () =>
    captureTools(surface.register as Parameters<typeof captureTools>[0]),
  );
}

/** The fixture for one tool, with any connector-specific overrides applied. */
export function argsFor(
  surface: ConnectorToolSurface,
  tools: CapturedTools,
  name: string,
): Record<string, unknown> | undefined {
  return fixtureFor(tools.get(name).schema as ParsableSchema, ARG_OVERRIDES.get(surface.id) ?? {});
}
