/**
 * No caller-supplied value reaches a spawned CLI's argv unchecked.
 *
 * Swept, not listed: every connector that spawns a CLI is found from its imports, every tool it
 * registers is called, and every string argument is tried with values each CLI would misread. For
 * each tool the sweep first calls it with ordinary values and records which argument reached which
 * CLI's argv — so a refusal below is measured against an argument known to arrive, and cannot pass
 * because the argument was never used. Then, one argument at a time:
 *
 *  - an argument that reached argv must be REFUSED by the tool's own schema, with nothing spawned,
 *    for a value starting with `-` (read as a flag: `--kubeconfig=<path>` as a pod name runs that
 *    kubeconfig's exec plugin), one with a control character, one over 1024 characters, and — for
 *    the CLI it reached — a value `aws` would replace by a file or URL (`file://`, `fileb://`,
 *    `http(s)://`, shorthand `@=`) or one `az` would replace by a file (`@<path>`, `=@`). The
 *    schema, because that refusal comes before anything else a call does, a consent prompt
 *    included: a check in the handler would let the owner be asked to approve a call bound to fail;
 *  - an argument that did not reach argv may be anything, and must still not reach argv.
 *
 * Found unchecked by this sweep and fixed with it: kubectl positionals in kubernetes and gcp, the
 * gcloud positionals in gcp, every azure argument, and every aws and iac one.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resetConnectorModeForTests, setConnectorMode } from "../shared/connector-mode.ts";
import {
  type CapturedTools,
  type ConnectorRegistrar,
  captureTools,
  stubFetch,
  stubSpawn,
  withEnv,
} from "./connector-tool-harness.ts";
import { fixtureFor, type ParsableSchema } from "./tool-arg-fixture.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const CONNECTORS = join(ROOT, "connectors");

/**
 * The connectors this sweep must find. Pinned so that a broken discovery fails here rather than
 * sweeping nothing; a twelfth connector that spawns a CLI is swept the day it lands and then
 * fails this list until it is added to it.
 */
const EXPECTED_SPAWNING = [
  "athena",
  "aws",
  "azure",
  "bigquery",
  "cloud-logging",
  "cloudwatch",
  "gcp",
  "iac",
  "kubernetes",
  "sagemaker",
  "vertex-ai",
];

/**
 * The kubernetes connector copies the kubeconfig it is pointed at, so the file has to exist; its
 * content is never read by the stubbed kubectl.
 */
const SWEEP_KUBE_DIR = mkdtempSync(join(tmpdir(), "nimbus-sweep-kube-"));
const SWEEP_KUBECONFIG = join(SWEEP_KUBE_DIR, "kubeconfig");
writeFileSync(SWEEP_KUBECONFIG, "apiVersion: v1\nkind: Config\n");
afterAll(() => {
  rmSync(SWEEP_KUBE_DIR, { recursive: true, force: true });
});

/** What a connector reads at call time, held fixed so its argv is the same on every machine. */
const CALL_ENV: Record<string, string | undefined> = {
  KUBECONFIG: SWEEP_KUBECONFIG,
  // The kubernetes tools take a `context` that must equal this (the sweep names it nimbus-sweep-context).
  KUBE_CONTEXT: "nimbus-sweep-context",
  BIGQUERY_PROJECT: "nimbus-sweep-project",
  GOOGLE_CLOUD_PROJECT: undefined,
  VERTEX_AI_REGION: undefined,
  // Unset, so the azure cost tools take their token from the stubbed `az` on every machine.
  AZURE_TENANT_ID: undefined,
  AZURE_CLIENT_ID: undefined,
  AZURE_CLIENT_SECRET: undefined,
  // Unset, so the gcp cost tools take their token from the stubbed `gcloud` on every machine.
  GOOGLE_APPLICATION_CREDENTIALS: undefined,
};

/** Each class of value a CLI would misread, and the CLIs it is hostile to (`*` for every one). */
const HOSTILE: readonly { readonly kind: string; readonly cli: string; readonly value: string }[] =
  [
    { kind: "flag", cli: "*", value: "--kubeconfig=/tmp/nimbus-sweep-flag" },
    { kind: "flag", cli: "*", value: "-nimbus-sweep" },
    { kind: "control", cli: "*", value: `nimbus${String.fromCharCode(0x0a)}sweep` },
    { kind: "length", cli: "*", value: "x".repeat(1025) },
    { kind: "aws-load", cli: "aws", value: "file:///etc/hosts" },
    { kind: "aws-load", cli: "aws", value: "fileb:///etc/hosts" },
    { kind: "aws-load", cli: "aws", value: "http://169.254.169.254/latest/meta-data/" },
    { kind: "aws-load", cli: "aws", value: "https://example.invalid/nimbus-sweep" },
    { kind: "aws-shorthand", cli: "aws", value: "Key@=file:///etc/hosts" },
    { kind: "az-load", cli: "az", value: "@/etc/hosts" },
    { kind: "az-load", cli: "az", value: "@-" },
    { kind: "az-load", cli: "az", value: "nimbus=@/etc/hosts" },
    { kind: "az-load", cli: "az", value: "=@/etc/hosts" },
    { kind: "az-load", cli: "az", value: "=@-" },
  ];

/**
 * Arguments allowed to reach argv despite a hostile class, each with the reason. Not a convenience
 * list: an entry must still describe an argument that reaches argv, or this sweep fails it as stale.
 *
 * Empty. Its one entry was a CloudFormation template body, which now reaches `aws` as a file: a
 * document belongs in a file, not in argv.
 */
const ALLOWED: readonly {
  readonly tool: string;
  readonly field: string;
  readonly kinds: readonly string[];
  readonly reason: string;
}[] = [];

/**
 * Tools of a CLI connector that call their API over HTTPS and hand no caller value to any CLI: the
 * azure cost tools reach ARM with a token that may come from `az account get-access-token`, whose
 * argv is fixed. The sweep cannot ask an ordinary value to arrive in argv, so it asks the opposite:
 * an ordinary value of each string argument reaches no CLI (else the tool is not HTTPS-only and
 * belongs in the ordinary sweep), and every hostile value in every string argument reaches none
 * either. `connectors/azure/test/` and `connectors/gcp/test/` pin each one's requests. The gcp cost
 * tools are the same: their token may come from `gcloud config config-helper`.
 */
const HTTPS_ONLY: ReadonlySet<string> = new Set([
  "azure_cost_list",
  "azure_budget_list",
  "azure_budget_get",
  "azure_budget_create",
  "azure_budget_update",
  "azure_budget_delete",
  "azure_advisor_cost_recommendation_list",
  "azure_advisor_recommendation_get",
  "azure_advisor_recommendation_postpone",
  "azure_advisor_recommendation_dismiss",
  "azure_advisor_recommendation_reactivate",
  // gcp cost tools: Google's REST APIs, with a token from a key file or `gcloud config
  // config-helper`, whose argv is fixed. `connectors/gcp/test/` pins each one's requests.
  "gcp_cost_list",
  "gcp_budget_list",
  "gcp_budget_get",
  "gcp_budget_create",
  "gcp_budget_update",
  "gcp_budget_delete",
  "gcp_cost_recommendation_list",
  "gcp_recommendation_get",
  "gcp_recommendation_mark_claimed",
  "gcp_recommendation_mark_succeeded",
  "gcp_recommendation_mark_failed",
  "gcp_recommendation_mark_dismissed",
]);

/**
 * Tools whose ORDINARY arguments are refused by design, so no baseline call can reach a CLI: each
 * is bound to a state a generic argument cannot name (a saved plan file with the hash it was
 * approved under, a change set made for exactly this template, a manifest the namespaced-kind
 * scanner accepts with its hash), or refused outright. The value maps each argument that reaches
 * argv to the CLI it is handed to; the others reach none. For these the sweep still tries every
 * hostile value in every string argument and requires that none reaches an argv, which holds
 * because the schema refuses each before anything runs; what it cannot show is that an ordinary
 * value does arrive, and `iac/test/tools.test.ts` and `kubernetes/test/tools.test.ts` pin each
 * one's exact argv.
 */
const BOUND_TO_STATE: ReadonlyMap<string, Readonly<Record<string, string>>> = new Map([
  ["iac_terraform_plan", { workingDirectory: "terraform" }],
  ["iac_terraform_destroy_plan", { workingDirectory: "terraform" }],
  ["iac_terraform_show_json", { workingDirectory: "terraform", planFile: "terraform" }],
  ["iac_terraform_apply", { workingDirectory: "terraform", planFile: "terraform" }],
  ["iac_terraform_destroy", { workingDirectory: "terraform", planFile: "terraform" }],
  ["iac_terraform_apply_refresh_only", { workingDirectory: "terraform", planFile: "terraform" }],
  ["iac_terraform_plan_refresh_only", { workingDirectory: "terraform" }],
  ["iac_cloudformation_changeset_create", { stackName: "aws" }],
  ["iac_cloudformation_changeset_discard", { stackName: "aws", changeSetId: "aws" }],
  ["iac_cloudformation_deploy", { stackName: "aws", changeSetId: "aws" }],
  ["iac_pulumi_up", { workingDirectory: "pulumi" }],
  ["k8s_manifest_plan", { namespace: "kubectl" }],
  ["k8s_manifest_apply", { namespace: "kubectl" }],
]);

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
function importsReach(file: string, target: string, seen = new Set<string>()): boolean {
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
function spawningConnectors(): string[] {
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
    .sort();
}

async function registrarOf(id: string): Promise<ConnectorRegistrar> {
  const mod = (await import(join(CONNECTORS, id, "src", "tools.ts"))) as Record<string, unknown>;
  const entry = Object.entries(mod).find(
    ([name, value]) => /^register[A-Za-z]+Tools$/.test(name) && typeof value === "function",
  );
  if (entry === undefined) {
    throw new Error(`${id}: no register…Tools export in src/tools.ts`);
  }
  return entry[1] as ConnectorRegistrar;
}

/**
 * Values a schema accepts that no generic string is: an EC2 instance id is `i-` and hex digits.
 * A plain `z.object` strips a key it does not declare, so seeding every tool with this is harmless.
 */
const SWEEP_SEED: Record<string, unknown> = {
  instanceId: "i-0123456789abcdef0",
  // iac: a plan hash and a change set ARN, which no generic string satisfies.
  planSha256: "a".repeat(64),
  diffSha256: "a".repeat(64),
  changeSetId:
    "arn:aws:cloudformation:us-east-1:123456789012:changeSet/nimbus-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-0123456789ab/11111111-2222-3333-4444-555555555555",
  // aws cost tools: a currency code, ARNs of a set form, a tag monitor (its key is then swept),
  // and the fields a write needs to have anything to change.
  currency: "USD",
  amount: 1,
  monitorArn: "arn:aws:ce::123456789012:anomalymonitor/m-1",
  // A different ARN from monitorArn's, so argv names the field that put it there.
  monitorArns: ["arn:aws:ce::123456789012:anomalymonitor/m-2"],
  subscriptionArn: "arn:aws:ce::123456789012:anomalysubscription/s-1",
  dimension: "TAG",
  emails: ["ops@example.com"],
  thresholdAbsolute: 1,
  tags: [{ key: "team", status: "Active" }],
  // azure cost tools: an ARM scope, a subscription, an Advisor recommendation's ARM id and a
  // budget start on the first of a month.
  scope: "/subscriptions/00000000-0000-0000-0000-000000000000",
  subscriptionId: "00000000-0000-0000-0000-000000000000",
  id: "/subscriptions/00000000-0000-0000-0000-000000000000/providers/Microsoft.Advisor/recommendations/r1",
  startDate: "2026-12-01",
  // gcp cost tools: a billing account, full budget and cost recommendation names, a recommender
  // parent and location, an export table, and a threshold a budget create needs.
  billingAccountId: "01A2B3-C4D5E6-F7A8B9",
  budget: "billingAccounts/01A2B3-C4D5E6-F7A8B9/budgets/b-1",
  recommendation:
    "projects/acme-prod/locations/global/recommenders/google.compute.IdleResourceRecommender/recommendations/r1",
  parent: "projects/acme-prod",
  location: "global",
  exportTable: "acme-prod.billing.gcp_billing_export_v1_01A2B3_C4D5E6_F7A8B9",
  thresholds: [{ percent: 90 }],
  // One alert both budget writes accept: aws reads type, thresholdPercent and emails, azure reads
  // threshold and contactEmails, and each strips the other's keys.
  alerts: [
    {
      type: "ACTUAL",
      thresholdPercent: 80,
      emails: ["ops@example.com"],
      threshold: 80,
      contactEmails: ["ops@example.com"],
    },
  ],
};

/**
 * The reply every stubbed CLI gives. The read tools that PROJECT a reply (a deployment, a node pool,
 * an EC2 instance, a Lambda function) refuse one that holds none of their fields, as they should, so the generic
 * `{}` is replaced by one object that carries a field of each.
 */
const SWEEP_REPLY = JSON.stringify({
  metadata: { name: "x" },
  count: 1,
  Reservations: [{ Instances: [{ InstanceId: "i-0123456789abcdef0" }] }],
  services: [{ serviceName: "x" }],
  FunctionName: "x",
  // iac_cloudformation_changeset_get refuses a change set of another stack: this one is of the
  // stack the sweep names (`nimbus-sweep-<field>`, see sweepArgs).
  StackName: "nimbus-sweep-stackName",
  // aws cost tools: the account sts names, a budget, a monitor and a subscription to read back,
  // and the ARNs a create returns.
  Account: "123456789012",
  Budgets: [],
  Anomalies: [],
  CostAllocationTags: [],
  ResultsByTime: [],
  items: [],
  Budget: { BudgetName: "x", BudgetType: "COST", TimeUnit: "MONTHLY" },
  AnomalyMonitors: [{ MonitorArn: "arn:aws:ce::123456789012:anomalymonitor/m-1" }],
  AnomalySubscriptions: [
    {
      SubscriptionArn: "arn:aws:ce::123456789012:anomalysubscription/s-1",
      Frequency: "DAILY",
      Subscribers: [],
    },
  ],
  MonitorArn: "arn:aws:ce::123456789012:anomalymonitor/m-1",
  SubscriptionArn: "arn:aws:ce::123456789012:anomalysubscription/s-1",
  // azure cost tools: the token `az account get-access-token` gives, so their ARM call is made.
  accessToken: "nimbus-sweep-token",
  expires_on: 4102444800,
  // gcp cost tools: the token `gcloud config config-helper` gives, so their Google call is made.
  credential: { access_token: "nimbus-sweep-token", token_expiry: "2100-01-01T00:00:00Z" },
});

/**
 * Arguments the tool's schema accepts, every optional string included, each string set to a value
 * that names its field — so a value found in argv says which argument put it there.
 */
function sweepArgs(name: string, schema: ParsableSchema): Record<string, unknown> {
  const base = fixtureFor(schema, SWEEP_SEED);
  if (base === undefined) {
    throw new Error(`${name}: no generic arguments satisfy its schema`);
  }
  const shape = (schema as { shape?: Record<string, unknown> }).shape ?? {};
  const args: Record<string, unknown> = { ...base };
  for (const field of Object.keys(shape)) {
    const named = `nimbus-sweep-${field}`;
    if (typeof args[field] === "string" || !(field in args)) {
      const tried = { ...args, [field]: named };
      if (schema.safeParse(tried).success) {
        args[field] = named;
      }
    }
  }
  return args;
}

interface Run {
  readonly refused: boolean;
  readonly argv: readonly (readonly string[])[];
}

async function run(
  tools: CapturedTools,
  name: string,
  args: Record<string, unknown>,
): Promise<Run> {
  const spawn = stubSpawn({ stdout: SWEEP_REPLY });
  const http = stubFetch({ body: "{}" });
  try {
    let refused = false;
    await withEnv(CALL_ENV, async () => {
      try {
        await tools.call(name, args);
      } catch {
        refused = true;
      }
    });
    return { refused, argv: spawn.calls.map((c) => c.command) };
  } finally {
    http.restore();
    spawn.restore();
  }
}

/**
 * What is wrong with how tool `name` treats a hostile value in `field`, given the CLIs an ordinary
 * value of it reached (`clis`, empty when it reached none).
 *
 * An argument that reached a CLI must be refused by the tool's schema, before anything spawns, for
 * each value hostile to that CLI; a value hostile only to ANOTHER CLI is not tried, since `file://x`
 * as a gcloud project is read as written and refused by gcloud. An argument that reached no CLI is
 * tried with every hostile value, and must not let any of them reach argv either.
 */
async function fieldViolations(
  tools: CapturedTools,
  name: string,
  args: Record<string, unknown>,
  field: string,
  clis: readonly string[],
  allowedUsed: Set<(typeof ALLOWED)[number]>,
): Promise<string[]> {
  const found: string[] = [];
  const schema = tools.get(name).schema as ParsableSchema;
  for (const hostile of HOSTILE) {
    const hostileHere = clis.length > 0 && (hostile.cli === "*" || clis.includes(hostile.cli));
    if (clis.length > 0 && !hostileHere) {
      continue;
    }
    const allowed = ALLOWED.find(
      (a) => a.tool === name && a.field === field && a.kinds.includes(hostile.kind),
    );
    if (allowed !== undefined && hostileHere) {
      allowedUsed.add(allowed);
      continue;
    }
    const hostileArgs = { ...args, [field]: hostile.value };
    const attempt = await run(tools, name, hostileArgs);
    const leaked = clisCarrying(attempt.argv, hostile.value);
    if (leaked.length > 0) {
      found.push(`${name}.${field}: a ${hostile.kind} value reached ${leaked.join(", ")}`);
    } else if (hostileHere && (!attempt.refused || attempt.argv.length > 0)) {
      found.push(`${name}.${field}: a ${hostile.kind} value was not refused before every spawn`);
    } else if (hostileHere && schema.safeParse(hostileArgs).success) {
      found.push(
        `${name}.${field}: a ${hostile.kind} value was refused after its schema accepted it`,
      );
    }
  }
  return found;
}

/** The CLIs whose argv carries `value` in some element. */
function clisCarrying(argv: readonly (readonly string[])[], value: string): string[] {
  return argv
    .filter((command) => command.some((arg) => arg.includes(value)))
    .map((command) => basename(command[0] ?? "").replace(/\.(?:cmd|exe|bat)$/i, ""));
}

describe("caller-supplied CLI arguments", () => {
  const ids = spawningConnectors();

  test("are swept in every connector that spawns a CLI", () => {
    expect(ids).toEqual(EXPECTED_SPAWNING);
  });

  test("every BOUND_TO_STATE tool is still registered by a swept connector", async () => {
    // An entry for a renamed or removed tool would exempt nothing and say nothing; it is stale.
    resetConnectorModeForTests();
    setConnectorMode("gateway");
    try {
      const registered = new Set<string>();
      for (const id of ids) {
        for (const name of captureTools(await registrarOf(id)).names()) registered.add(name);
      }
      expect([...BOUND_TO_STATE.keys()].filter((name) => !registered.has(name))).toEqual([]);
      expect([...HTTPS_ONLY].filter((name) => !registered.has(name))).toEqual([]);
    } finally {
      resetConnectorModeForTests();
    }
  });

  // aws, sweeping every argument of every tool, took 2.3 s to 5.9 s on the Windows runner, so
  // Bun's 5 s default failed it by runner speed alone.
  const SWEEP_TIMEOUT_MS = 30_000;
  for (const id of ids) {
    test(
      `${id}: no tool hands its CLI an unchecked value`,
      async () => {
        resetConnectorModeForTests();
        setConnectorMode("gateway");
        try {
          const tools = captureTools(await registrarOf(id));
          const violations: string[] = [];
          const allowedUsed = new Set<(typeof ALLOWED)[number]>();
          for (const name of tools.names()) {
            const args = sweepArgs(name, tools.get(name).schema as ParsableSchema);
            const bound = BOUND_TO_STATE.get(name);
            if (bound !== undefined) {
              // A mapped field the tool no longer has would quietly stop being swept as bound.
              for (const field of Object.keys(bound)) {
                if (!(field in args))
                  violations.push(`stale BOUND_TO_STATE field: ${name}.${field}`);
              }
              for (const [field, value] of Object.entries(args)) {
                if (typeof value === "string") {
                  const cli = bound[field];
                  violations.push(
                    ...(await fieldViolations(
                      tools,
                      name,
                      args,
                      field,
                      cli === undefined ? [] : [cli],
                      allowedUsed,
                    )),
                  );
                }
              }
              continue;
            }
            if (HTTPS_ONLY.has(name)) {
              const ordinary = await run(tools, name, args);
              for (const [field, value] of Object.entries(args)) {
                if (typeof value !== "string") continue;
                const reached = clisCarrying(ordinary.argv, value);
                if (reached.length > 0) {
                  violations.push(
                    `${name}.${field}: reached ${reached.join(", ")}, so it is not HTTPS-only`,
                  );
                }
                violations.push(
                  ...(await fieldViolations(tools, name, args, field, [], allowedUsed)),
                );
              }
              continue;
            }
            const baseline = await run(tools, name, args);
            if (baseline.refused || baseline.argv.length === 0) {
              violations.push(`${name}: ordinary arguments did not reach a CLI`);
              continue;
            }
            for (const [field, value] of Object.entries(args)) {
              if (typeof value === "string") {
                const clis = clisCarrying(baseline.argv, value);
                violations.push(
                  ...(await fieldViolations(tools, name, args, field, clis, allowedUsed)),
                );
              }
            }
          }
          for (const allowed of ALLOWED) {
            if (tools.names().includes(allowed.tool) && !allowedUsed.has(allowed)) {
              violations.push(
                `stale allowance: ${allowed.tool}.${allowed.field} no longer reaches argv`,
              );
            }
          }
          expect(violations).toEqual([]);
        } finally {
          resetConnectorModeForTests();
        }
      },
      SWEEP_TIMEOUT_MS,
    );
  }
});

/**
 * The discovery above, on files written for it: every real CLI connector imports the chokepoint or
 * `run-cli-json.ts` directly, so only here is the indirect case shown at all.
 */
describe("importsReach", () => {
  function tree(files: Record<string, string>): { at: (name: string) => string; done: () => void } {
    const dir = mkdtempSync(join(tmpdir(), "nimbus-imports-reach-"));
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(dir, name), content);
    }
    return {
      at: (name) => join(dir, name),
      done: () => rmSync(dir, { recursive: true, force: true }),
    };
  }

  test("follows a chain through a helper, in every import form", () => {
    const t = tree({
      "target.ts": "export const spawnIt = 1;",
      "helper.ts": 'export { spawnIt } from "./target.ts";',
      "chain.ts": 'import { spawnIt } from "./helper.ts"; export const x = spawnIt;',
      "dynamic.ts": 'export const load = () => import("./helper.ts");',
      "required.ts": 'const h = require("./helper.ts"); export const y = h;',
      "extensionless.ts": 'import { spawnIt } from "./helper"; export const z = spawnIt;',
      "shebang.ts": '#!/usr/bin/env bun\nimport "./chain.ts";',
    });
    try {
      for (const file of [
        "chain.ts",
        "dynamic.ts",
        "required.ts",
        "extensionless.ts",
        "shebang.ts",
      ]) {
        expect({ file, reaches: importsReach(t.at(file), t.at("target.ts")) }).toEqual({
          file,
          reaches: true,
        });
      }
    } finally {
      t.done();
    }
  });

  test("does not reach through a type-only import, a package, or a cycle that never gets there", () => {
    const t = tree({
      "target.ts": "export type Spawn = () => void;",
      "typed.ts": 'import type { Spawn } from "./target.ts"; export type S = Spawn;',
      "package.ts": 'import { spawn } from "node:child_process"; export const s = spawn;',
      "a.ts": 'import "./b.ts";',
      "b.ts": 'import "./a.ts";',
    });
    try {
      for (const file of ["typed.ts", "package.ts", "a.ts"]) {
        expect({ file, reaches: importsReach(t.at(file), t.at("target.ts")) }).toEqual({
          file,
          reaches: false,
        });
      }
    } finally {
      t.done();
    }
  });

  test("fails, rather than ending the search, on an import that names no file", () => {
    const t = tree({ "broken.ts": 'import "./missing.ts";' });
    try {
      expect(() => importsReach(t.at("broken.ts"), t.at("target.ts"))).toThrow(
        "imports ./missing.ts, which names no file",
      );
    } finally {
      t.done();
    }
  });
});
