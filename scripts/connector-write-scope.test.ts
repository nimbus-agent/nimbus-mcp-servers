/**
 * Every write tool's STANDALONE gate, asserted one tool at a time.
 *
 * Outside the gateway the consent kit checks each mutation against
 * `NIMBUS_MCP_<SERVICE>_WRITE_SCOPE` before it asks a human, using the target the tool's own
 * `scopeTargetOf` derives from its arguments. That derivation IS the allow-list: a tool that scoped
 * its writes by the wrong argument would let an operator's `repo:acme/api` authorise a mutation
 * somewhere else. Almost nothing exercised it, because every other tools test runs in gateway
 * mode, where the gateway is the gate and the scope is never read.
 *
 * So for every write tool this asserts, with no request and no subprocess allowed:
 *
 *   - OUT of scope: a scope naming the same kind with a different value refuses, naming exactly the
 *     target, before any prompt;
 *   - IN scope: the exact term clears the scope check — the human is asked, about the tool's own
 *     action type — and a declined prompt still sends nothing. The Terraform applies are the one
 *     exception: they run `terraform show` on the saved plan first, to say in the prompt what it does.
 *     The monday.com column writes and the Azure DevOps ticket writes read first too, to show what
 *     is there now; nothing but a read goes out.
 *
 * Together those pin both halves of the target, kind and value, and the action type the human is
 * shown. The variable is derived from the connector id, which is what the docs promise; writing the
 * table found two connectors whose writes could not be enabled at all (apple's two registrars that
 * each rejected the other's scope kind, and argocd reading `NIMBUS_MCP_APP_WRITE_SCOPE`).
 *
 * The table is checked against the tree in both directions — the connectors that register a write
 * tool, and each one's write tools as an eliciting client sees them — so a new write tool fails here
 * until its scope target is written down.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { azure } from "../connectors/azure-devops/test/fake-azure-devops.ts";
import { beforeReply } from "../connectors/monday/test/fake-monday.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../shared/connector-mode.ts";
import { registersWriteTool } from "../standalone/src/launcher.ts";
import { connectorDirs } from "./check-connector-consent.ts";
import {
  captureStandaloneTools,
  type RecordedRequest,
  type StandaloneCapture,
  type StubReply,
  stubFetch,
  stubSpawn,
  withEnv,
} from "./connector-tool-harness.ts";
import { CLOUD_WRITES } from "./connector-write-scope/cloud.ts";
import { CODE_WRITES } from "./connector-write-scope/code.ts";
import { DATA_WRITES } from "./connector-write-scope/data.ts";
import { WORK_WRITES } from "./connector-write-scope/work.ts";
import type { ConnectorWrites } from "./connector-write-scope/write-case.ts";
import { fixtureFor, type ParsableSchema } from "./tool-arg-fixture.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");

/** Write tools no consent can unlock, and the refusal they answer with in standalone mode. */
const ALWAYS_REFUSED: Readonly<Record<string, string>> = {
  iac_pulumi_up:
    "iac_pulumi_up is refused: Pulumi saved update plans are documented as experimental, so no plan-bound apply exists (OR-W34-2)",
};

/**
 * Every connector that registers a write tool, with each write tool's expected scope target.
 *
 * Arguments name only what the target is derived from; `fixtureFor` supplies the rest. A tool
 * whose target falls back to a default when an argument is omitted is listed twice, with and
 * without it.
 */
const WRITES: ConnectorWrites = {
  ...CLOUD_WRITES,
  ...CODE_WRITES,
  ...DATA_WRITES,
  ...WORK_WRITES,
};

interface ReadBefore {
  readonly reply: (request: RecordedRequest) => StubReply | undefined;
  readonly requests: number;
  /** What a read is sent as: anything else would be a change nobody was asked about. */
  readonly method: "GET" | "POST";
}

const mondayItem: ReadBefore = { reply: beforeReply, requests: 1, method: "POST" };
/** Answers a GET only, so a change that went out unasked would fail the test. */
const azureTicket: ReadBefore = { reply: azure(), requests: 1, method: "GET" };

/** Write tools that read their target before they ask, and how that is answered. */
const READS_BEFORE_ASKING: Readonly<Record<string, ReadBefore>> = {
  monday_item_update: mondayItem,
  monday_item_status_set: mondayItem,
  monday_item_assign: mondayItem,
  azure_devops_ticket_comment_add: azureTicket,
  azure_devops_ticket_update: azureTicket,
  // The ticket, then the states its type can have.
  azure_devops_ticket_state_set: { ...azureTicket, requests: 2 },
  azure_devops_ticket_assign: azureTicket,
};

/** The variable docs/configuration.md names for a connector: `NIMBUS_MCP_<SERVICE>_WRITE_SCOPE`. */
function scopeEnvOf(id: string): string {
  return `NIMBUS_MCP_${id.toUpperCase().replaceAll("-", "_")}_WRITE_SCOPE`;
}

/** Whether any of a connector's source files registers a write tool — the consent audit's scan. */
function registersWrites(id: string): boolean {
  const src = join(ROOT, "connectors", id, "src");
  return readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .some((f) => registersWriteTool(readFileSync(join(src, f), "utf8")));
}

/** Obsidian resolves its vaults while registering, so it cannot register without the variable. */
const REGISTRATION_ENV = {
  OBSIDIAN_VAULT_PATHS_JSON: JSON.stringify([join(tmpdir(), "nimbus-write-scope-no-vault")]),
  // gmail_thread_archive registers only for a token holding gmail.modify, and the google-calendar
  // writes only for one holding the calendar scope.
  GOOGLE_OAUTH_SCOPES:
    "https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/calendar",
};

/**
 * Read at CALL time by a tool's `refuseBefore`: Firebase refuses an app outside FIREBASE_APP_IDS
 * before scope, so the census configures the app it calls (otherwise every row reads that refusal).
 * Kubecost's create is scoped to the host of KUBECOST_URL, which its `scopeTargetOf` reads,
 * and Flexera's to the organization FLEXERA_ORG_ID names. monday.com and Azure DevOps reads need
 * a token, and Azure DevOps an organization.
 */
const CALL_ENV = {
  FIREBASE_APP_IDS: "1:123:android:zz",
  KUBECOST_URL: "http://kubecost.test:9090",
  FLEXERA_ORG_ID: "1105",
  MONDAY_API_TOKEN: "fake-token",
  AZURE_DEVOPS_ORG: "contoso",
  AZURE_DEVOPS_TOKEN: "fake-token",
};

/** Register `id` in standalone mode under `scope`, for a client that does or does not elicit. */
async function standalone(
  id: string,
  scope: string,
  elicitation: boolean,
): Promise<StandaloneCapture> {
  const connector = WRITES[id];
  if (connector === undefined) throw new Error(`no write table for ${id}`);
  let capture: StandaloneCapture | undefined;
  await withEnv(
    {
      ...REGISTRATION_ENV,
      [scopeEnvOf(id)]: scope,
      NIMBUS_MCP_AUDIT_LOG: undefined,
      NIMBUS_MCP_WRITE_BUDGET: undefined,
    },
    () => {
      capture = captureStandaloneTools(connector.register, {
        elicitation,
        answer: { action: "decline" },
      });
    },
  );
  if (capture === undefined) throw new Error(`${id} did not register`);
  return capture;
}

/**
 * Call one write tool with every request and subprocess refused, and return its JSON answer
 * alongside how many it attempted. `read` answers what a tool may read before it asks.
 */
async function callUnplugged(
  capture: StandaloneCapture,
  tool: string,
  args: Record<string, unknown>,
  read: (request: RecordedRequest) => StubReply | undefined = () => undefined,
): Promise<{
  answer: unknown;
  requests: number;
  commands: string[];
  sent: string[];
  methods: string[];
}> {
  const http = stubFetch(read);
  const spawn = stubSpawn();
  try {
    let answer: unknown;
    await withEnv(CALL_ENV, async () => {
      answer = await capture.tools.callJson(tool, args);
    });
    return {
      answer,
      requests: http.calls.length + spawn.calls.length,
      commands: spawn.calls.map((c) => c.command.filter((a) => /^[a-z]+$/.test(a)).join(" ")),
      sent: http.calls.map((c) => c.body ?? ""),
      methods: http.calls.map((c) => c.method),
    };
  } finally {
    spawn.restore();
    http.restore();
  }
}

/** `args` completed by `fixtureFor` into arguments the tool's own schema accepts. */
function completeArgs(
  capture: StandaloneCapture,
  tool: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const full = fixtureFor(capture.tools.get(tool).schema as ParsableSchema, args);
  if (full === undefined)
    throw new Error(`no arguments satisfy ${tool}'s schema from ${JSON.stringify(args)}`);
  return full;
}

/** A real saved plan under its expected name, for the tools that read it before they ask. */
async function withSavedPlan(
  given: Record<string, unknown>,
  fn: (args: Record<string, unknown>) => Promise<void>,
): Promise<void> {
  if (typeof given["planFile"] !== "string") return await fn(given);
  const dir = mkdtempSync(join(tmpdir(), "nimbus-write-scope-plan-"));
  const planFile = join(dir, basename(given["planFile"]));
  writeFileSync(planFile, "plan");
  const planSha256 = createHash("sha256").update("plan").digest("hex");
  try {
    await withEnv({ NIMBUS_IAC_PLAN_DIR: dir }, () => fn({ ...given, planFile, planSha256 }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("standalone");
});

afterEach(() => {
  resetConnectorModeForTests();
});

describe("standalone write scope", () => {
  it("lists exactly the connectors that register a write tool", () => {
    const fromTree = connectorDirs(ROOT).filter(registersWrites);
    // A guard against a vacuous pass: the scan must find the write-capable connectors at all.
    expect(fromTree.length).toBeGreaterThan(30);
    expect(Object.keys(WRITES).sort((a, b) => a.localeCompare(b))).toEqual(fromTree);
  });

  for (const [id, { cases }] of Object.entries(WRITES)) {
    const env = scopeEnvOf(id);
    const firstTarget = cases[0]?.[3] ?? "";

    describe(id, () => {
      it("offers its write tools only to a client that can ask a human", async () => {
        const reads = (await standalone(id, firstTarget, false)).tools.names();
        const all = (await standalone(id, firstTarget, true)).tools.names();
        const writes = all.filter((name) => !reads.includes(name));
        expect(writes).toEqual(
          [...new Set(cases.map(([tool]) => tool))].sort((a, b) => a.localeCompare(b)),
        );
      });

      for (const [tool, mutates, given, target] of cases) {
        const alwaysRefused = ALWAYS_REFUSED[tool];
        if (alwaysRefused !== undefined) {
          // Refused on every door before scope, budget or prompt: no consent can lift it.
          it(`${tool} is refused inside and outside ${target} alike, asking and sending nothing`, async () => {
            for (const scope of [target, `${target.slice(0, target.indexOf(":"))}:other`]) {
              const capture = await standalone(id, scope, true);
              const { answer, requests } = await callUnplugged(
                capture,
                tool,
                completeArgs(capture, tool, given),
              );
              expect(answer).toEqual({ ok: false, error: alwaysRefused });
              expect(capture.prompts).toEqual([]);
              expect(requests).toBe(0);
            }
          });
          continue;
        }
        describe(`${tool} ${JSON.stringify(given)}`, () => {
          it(`refuses outside ${target}, before asking or sending anything`, async () => {
            const kind = target.slice(0, target.indexOf(":"));
            const capture = await standalone(
              id,
              `${kind}:not-${target.slice(kind.length + 1)}`,
              true,
            );
            const { answer, requests } = await callUnplugged(
              capture,
              tool,
              completeArgs(capture, tool, given),
            );
            expect(answer).toEqual({
              ok: false,
              error: `out of scope: ${target} is not in ${env}`,
            });
            expect(capture.prompts).toEqual([]);
            expect(requests).toBe(0);
          });

          it(`asks a human about ${mutates} inside ${target}, and a refusal sends nothing`, async () => {
            const capture = await standalone(id, target, true);
            await withSavedPlan(given, async (args) => {
              const read = READS_BEFORE_ASKING[tool];
              const { answer, requests, commands, sent, methods } = await callUnplugged(
                capture,
                tool,
                completeArgs(capture, tool, args),
                read?.reply,
              );
              expect(answer).toEqual({
                ok: false,
                error: "not approved: the operation was declined, cancelled, or timed out",
              });
              expect(capture.prompts.map((p) => p.split("\n")[0])).toEqual([
                `Nimbus is about to perform ${mutates} with:`,
              ]);
              const readsPlan = args["planFile"] !== undefined;
              expect(commands).toEqual(readsPlan ? ["terraform show"] : []);
              expect(requests).toBe(commands.length + (read?.requests ?? 0));
              expect(sent.filter((body) => body.includes("mutation"))).toEqual([]);
              expect(methods.filter((method) => method !== read?.method)).toEqual([]);
            });
          });
        });
      }
    });
  }
});
