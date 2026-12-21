/**
 * The aws connector's cost tools: Cost Explorer, Budgets, cost anomalies, cost-allocation tags and
 * Cost Optimization Hub, in the cost kit's shapes. Registered by `registerAwsTools` with its own two
 * registrars, so every write here goes through the same consent gate as the connector's other
 * writes. Design: docs/superpowers/specs/2026-12-20-cost-connectors-design.md (step 1).
 *
 * Every JSON structure reaches the CLI as `file://<path>` in a scratch directory that is removed
 * however the call ends; a caller value never becomes a JSON argument.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { awsCliArg, isRecord } from "../../../shared/cli-json-kit.ts";
import type { WriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { cliDay, cliEndDay, costWindow, MAX_EPOCH_MS } from "../../../shared/cost-kit.ts";
import type { createZodToolRegistrar } from "../../../shared/mcp-tool-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import {
  awsBudget,
  BUDGET_TIME_UNITS,
  budgetDocument,
  budgetName,
  createAccountId,
  notificationsDocument,
  updatedBudgetDocument,
} from "./budgets.ts";
import {
  CE_METRICS,
  ceAnomaly,
  ceCostAllocationTag,
  ceCostRows,
  ceMonitor,
  ceSubscription,
  cliPage,
  MONITOR_DIMENSIONS,
  monitorDocument,
  subscriberProblem,
  subscribersDocument,
  subscriptionDocument,
  thresholdExpression,
} from "./cost-explorer.ts";
import { cohRecommendation } from "./cost-hub.ts";

/** Cost Explorer and Cost Optimization Hub have one endpoint, in us-east-1 (commercial partition). */
export const COST_REGION = ["--region", "us-east-1"] as const;

const CE_CHARGE =
  "One Cost Explorer request (AWS charges USD 0.01 per request); never pages on its own — pass nextCursor back for the next page.";

export interface AwsCostToolDeps {
  /** The read registrar `registerAwsTools` builds. */
  readonly reg: ReturnType<typeof createZodToolRegistrar>;
  readonly registerWriteTool: WriteToolRegistrar;
  /** `aws <args> --output json`, parsed; throws on a non-zero exit. */
  readonly run: (args: readonly string[]) => Promise<unknown>;
  /** `aws <args>`, for a command that prints nothing; throws on a non-zero exit. */
  readonly runOk: (args: readonly string[]) => Promise<void>;
  readonly now: () => number;
}

/**
 * Write each document to its own file in a fresh scratch directory (owner-only, never over an
 * existing file), hand `fn` the `file://` URL of each, and remove the directory however `fn` ends.
 */
export async function withScratchJson<K extends string, T>(
  files: Readonly<Record<K, unknown>>,
  fn: (urls: Readonly<Record<K, string>>) => Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "nimbus-aws-cost-"));
  try {
    const urls = {} as Record<K, string>;
    for (const key of Object.keys(files) as K[]) {
      const path = join(dir, `${key}.json`);
      writeFileSync(path, JSON.stringify(files[key]), {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
      urls[key] = `file://${path}`;
    }
    return await fn(urls);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const epochMs = z.number().int().nonnegative().max(MAX_EPOCH_MS);

const groupBySchema = z.object({
  type: z.enum(["DIMENSION", "TAG", "COST_CATEGORY"]),
  key: awsCliArg.max(1024),
});

/** An anomaly monitor's ARN, as Cost Explorer issues it. */
export const monitorArn = awsCliArg.regex(
  /^arn:aws[-a-z0-9]*:ce::\d{12}:anomalymonitor\/[-a-zA-Z0-9]+$/,
  "not an anomaly monitor ARN",
);

/** An anomaly subscription's ARN, as Cost Explorer issues it. */
export const subscriptionArn = awsCliArg.regex(
  /^arn:aws[-a-z0-9]*:ce::\d{12}:anomalysubscription\/[-a-zA-Z0-9]+$/,
  "not an anomaly subscription ARN",
);

/** How many records one list call returns at most (the service's MaxResults). */
const limit = z.number().int().min(1).max(100).default(50);

/** The CLI's own pagination for an auto-paginated list: one page of `max`, from `cursor`. */
/**
 * How one service family pages: the flag that takes its page token and the reply key that holds
 * the next one. These are the service's own parameters, not the CLI's --starting-token, because
 * the CLI refuses those beside --no-paginate.
 */
interface Paging {
  readonly tokenFlag: string;
  readonly tokenKey: string;
}
/** The Cost Explorer anomaly commands (GetAnomalies, GetAnomalyMonitors, GetAnomalySubscriptions). */
const CE_ANOMALY_PAGING: Paging = { tokenFlag: "--next-page-token", tokenKey: "NextPageToken" };
/** ListCostAllocationTags and Budgets' DescribeBudgets. */
const NEXT_TOKEN_PAGING: Paging = { tokenFlag: "--next-token", tokenKey: "NextToken" };
/** Cost Optimization Hub, which spells its token in camelCase. */
const COH_PAGING: Paging = { tokenFlag: "--next-token", tokenKey: "nextToken" };

/**
 * One service page of at most `max` records: exactly one request. Without --no-paginate the CLI
 * follows page tokens itself, and a service may return a short page with a token, so even equal
 * --page-size and --max-items can mean several requests (each billed, for Cost Explorer).
 */
function pageArgs(max: number, cursor: string | undefined, paging: Paging): string[] {
  return [
    "--no-paginate",
    "--max-results",
    String(max),
    ...(cursor === undefined ? [] : [paging.tokenFlag, cursor]),
  ];
}

/** The action types Cost Optimization Hub documents. */
const COH_ACTIONS = [
  "Rightsize",
  "Stop",
  "Upgrade",
  "PurchaseSavingsPlans",
  "PurchaseReservedInstances",
  "MigrateToGraviton",
  "Delete",
  "ScaleIn",
] as const;

/** A 12-digit AWS account id. */
const accountIdArg = awsCliArg.regex(/^\d{12}$/, "not a 12-digit AWS account id");

/** An email address as a subscriber takes it (the documented 6 to 302 characters). */
const email = awsCliArg.min(6).max(302).email("not an email address");

/**
 * An amount of money as a budget limit takes it: positive, at most 10^12, and plain decimal digits
 * when written out (AWS's pattern `([0-9]*\.)?[0-9]+`), so 1e-9 is refused rather than sent as text.
 */
const budgetAmount = z
  .number()
  .positive()
  .max(1e12)
  .refine((n) => /^\d+(\.\d+)?$/.test(String(n)), {
    message: "not a plain amount (digits and a point)",
  });

/** The currency of a budget's limit. Required: never assumed. */
const currencyCode = z.string().regex(/^[A-Z]{3}$/, "not a three-letter currency code");

const budgetAlert = z.object({
  type: z.enum(["ACTUAL", "FORECASTED"]),
  thresholdPercent: z.number().positive().max(1000),
  emails: z.array(email).min(1).max(10),
});

/** An SNS topic ARN, as an IMMEDIATE anomaly alert is sent to. */
const snsTopicArn = awsCliArg.regex(
  /^arn:aws[-a-zA-Z]*:sns:[a-z0-9-]+:\d{12}:[\w-]{1,256}(\.fifo)?$/,
  "not an SNS topic ARN",
);

/** A monitor's or subscription's name (the documented 0 to 1024 characters). */
const anomalyName = awsCliArg.max(1024);

const FREQUENCIES = ["DAILY", "IMMEDIATE", "WEEKLY"] as const;

/** The impact an alert fires at: an amount in the account's currency, or a percentage. */
const impactAmount = z.number().nonnegative().max(1e10);

/** The message of a document builder's refusal, for `refuseBefore`. */
function refusalOf(build: () => unknown): string | undefined {
  try {
    build();
    return undefined;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export function registerAwsCostTools(deps: AwsCostToolDeps): void {
  const { reg, registerWriteTool } = deps;
  const accountId = createAccountId(process.env, deps.run);

  /** One budget's raw record, or "budget not found" for a name AWS does not have. */
  async function describeBudget(name: string): Promise<Record<string, unknown>> {
    let reply: unknown;
    try {
      reply = await deps.run([
        "budgets",
        "describe-budget",
        "--account-id",
        await accountId(),
        "--budget-name",
        name,
        // Without it AWS leaves FilterExpression out, and update-budget, which replaces the whole
        // budget, would then drop the filter.
        "--show-filter-expression",
      ]);
    } catch (e) {
      if (e instanceof Error && /NotFoundException/.test(e.message)) {
        throw new Error("budget not found", { cause: e });
      }
      throw e;
    }
    const budget = isRecord(reply) ? reply["Budget"] : undefined;
    if (!isRecord(budget)) throw new Error("unexpected reply from aws budgets describe-budget");
    return budget;
  }

  reg(
    "aws_cost_recommendation_list",
    "Cost Optimization Hub recommendations (list-recommendations), each in the cost kit's recommendation shape {id, provider, accountId, service, resource, description, type, category, saving: {amount, period: 'month', currency}, resourcesAffected, createdAt, documentationUrl, status}, as {items, nextCursor, skipped}. The account must have opted in to Cost Optimization Hub. Narrow by actionTypes, resourceTypes (e.g. Ec2Instance, EbsVolume, RdsDbInstance), regions and accountIds. A recommendation id is valid for about 24 hours: AWS refreshes them daily.",
    z.object({
      actionTypes: z.array(z.enum(COH_ACTIONS)).min(1).max(8).optional(),
      resourceTypes: z.array(awsCliArg.max(64)).min(1).max(25).optional(),
      regions: z.array(awsCliArg.max(32)).min(1).max(30).optional(),
      accountIds: z.array(accountIdArg).min(1).max(100).optional(),
      limit,
      cursor: awsCliArg.max(8192).optional(),
    }),
    async (p) => {
      const filter: Record<string, unknown> = {};
      if (p.actionTypes !== undefined) filter["actionTypes"] = p.actionTypes;
      if (p.resourceTypes !== undefined) filter["resourceTypes"] = p.resourceTypes;
      if (p.regions !== undefined) filter["regions"] = p.regions;
      if (p.accountIds !== undefined) filter["accountIds"] = p.accountIds;
      const files: Record<string, unknown> = Object.keys(filter).length > 0 ? { filter } : {};
      let reply: unknown;
      try {
        reply = await withScratchJson(files, (urls) =>
          deps.run([
            "cost-optimization-hub",
            "list-recommendations",
            ...COST_REGION,
            ...pageArgs(p.limit, p.cursor, COH_PAGING),
            ...(urls["filter"] === undefined ? [] : ["--filter", urls["filter"]]),
          ]),
        );
      } catch (e) {
        if (e instanceof Error && /opt(?:ed)?[- ]?in|enrol/i.test(e.message)) {
          throw new Error(
            "Cost Optimization Hub is not enabled for this account: opt in first (aws cost-optimization-hub update-enrollment-status --status Active)",
            { cause: e },
          );
        }
        throw e;
      }
      return jsonResult(
        cliPage(
          reply,
          "items",
          cohRecommendation,
          "cost-optimization-hub list-recommendations",
          COH_PAGING.tokenKey,
        ),
      );
    },
  );

  reg(
    "aws_cost_allocation_tag_list",
    `The account's cost-allocation tag keys (list-cost-allocation-tags), each {key, type, status, lastUpdatedDate, lastUsedDate}, as {items, nextCursor, skipped}. Only an Active key groups spend (aws_cost_list's groupBy TAG). ${CE_CHARGE}`,
    z.object({
      status: z.enum(["Active", "Inactive"]).optional(),
      type: z.enum(["AWSGenerated", "UserDefined"]).optional(),
      limit,
      cursor: awsCliArg.max(8192).optional(),
    }),
    async (p) =>
      jsonResult(
        cliPage(
          await deps.run([
            "ce",
            "list-cost-allocation-tags",
            ...COST_REGION,
            ...pageArgs(p.limit, p.cursor, NEXT_TOKEN_PAGING),
            ...(p.status === undefined ? [] : ["--status", p.status]),
            ...(p.type === undefined ? [] : ["--type", p.type]),
          ]),
          "CostAllocationTags",
          ceCostAllocationTag,
          "ce list-cost-allocation-tags",
          NEXT_TOKEN_PAGING.tokenKey,
        ),
      ),
  );

  reg(
    "aws_budget_list",
    "The account's AWS Budgets, each {name, type, period, limit, unit, currency, actualSpend, forecastedSpend, startDate, endDate}, as {items, nextCursor, skipped}. A number that cannot be read is null; a usage budget's unit is not a currency. The account is AWS_ACCOUNT_ID, else the caller's (sts get-caller-identity).",
    z.object({ limit, cursor: awsCliArg.max(8192).optional() }),
    async (p) =>
      jsonResult(
        cliPage(
          await deps.run([
            "budgets",
            "describe-budgets",
            "--account-id",
            await accountId(),
            ...pageArgs(p.limit, p.cursor, NEXT_TOKEN_PAGING),
          ]),
          "Budgets",
          awsBudget,
          "budgets describe-budgets",
          NEXT_TOKEN_PAGING.tokenKey,
        ),
      ),
  );

  reg(
    "aws_budget_get",
    "One AWS budget by name, in the shape aws_budget_list returns; 'budget not found' when the account has none of that name.",
    z.object({ name: budgetName }),
    async (p) => {
      const budget = awsBudget(await describeBudget(p.name));
      if (budget === null) throw new Error("unexpected reply from aws budgets describe-budget");
      return jsonResult(budget);
    },
  );

  reg(
    "aws_cost_anomaly_list",
    `Cost anomalies Cost Explorer detected (get-anomalies), each {id, startDate, endDate, monitorArn, dimensionValue, feedback, score: {max, current}, impact: {total, actual, expected, percentage, max}, rootCauses}, as {items, nextCursor, skipped}. ${CE_CHARGE} Window: anomalies whose end falls in sinceMs/untilMs (default the last 30 days, at most 90: AWS keeps them 90 days). Narrow by monitorArn or feedback (YES, NO, PLANNED_ACTIVITY).`,
    z.object({
      sinceMs: epochMs.optional(),
      untilMs: epochMs.optional(),
      monitorArn: monitorArn.optional(),
      feedback: z.enum(["YES", "NO", "PLANNED_ACTIVITY"]).optional(),
      limit,
      cursor: awsCliArg.max(8192).optional(),
    }),
    async (p) => {
      const window = costWindow(p.sinceMs, p.untilMs, deps.now(), { defaultDays: 30, maxDays: 90 });
      const reply = await deps.run([
        "ce",
        "get-anomalies",
        ...COST_REGION,
        "--date-interval",
        `StartDate=${cliDay(window.startMs ?? 0)},EndDate=${cliEndDay(window.endMs)}`,
        ...(p.monitorArn === undefined ? [] : ["--monitor-arn", p.monitorArn]),
        ...(p.feedback === undefined ? [] : ["--feedback", p.feedback]),
        ...pageArgs(p.limit, p.cursor, CE_ANOMALY_PAGING),
      ]);
      return jsonResult(
        cliPage(reply, "Anomalies", ceAnomaly, "ce get-anomalies", CE_ANOMALY_PAGING.tokenKey),
      );
    },
  );

  reg(
    "aws_cost_anomaly_monitor_list",
    `The account's cost anomaly monitors (get-anomaly-monitors), each {arn, name, type, dimension, specification, createdAt, lastEvaluatedAt}, as {items, nextCursor, skipped}. ${CE_CHARGE}`,
    z.object({ limit, cursor: awsCliArg.max(8192).optional() }),
    async (p) =>
      jsonResult(
        cliPage(
          await deps.run([
            "ce",
            "get-anomaly-monitors",
            ...COST_REGION,
            ...pageArgs(p.limit, p.cursor, CE_ANOMALY_PAGING),
          ]),
          "AnomalyMonitors",
          ceMonitor,
          "ce get-anomaly-monitors",
          CE_ANOMALY_PAGING.tokenKey,
        ),
      ),
  );

  reg(
    "aws_cost_anomaly_subscription_list",
    `The account's cost anomaly alert subscriptions (get-anomaly-subscriptions), each {arn, name, frequency, monitorArns, subscribers: [{address, type, status}], thresholdExpression}, as {items, nextCursor, skipped}; monitorArn narrows to one monitor's. ${CE_CHARGE}`,
    z.object({
      monitorArn: monitorArn.optional(),
      limit,
      cursor: awsCliArg.max(8192).optional(),
    }),
    async (p) =>
      jsonResult(
        cliPage(
          await deps.run([
            "ce",
            "get-anomaly-subscriptions",
            ...COST_REGION,
            ...(p.monitorArn === undefined ? [] : ["--monitor-arn", p.monitorArn]),
            ...pageArgs(p.limit, p.cursor, CE_ANOMALY_PAGING),
          ]),
          "AnomalySubscriptions",
          ceSubscription,
          "ce get-anomaly-subscriptions",
          CE_ANOMALY_PAGING.tokenKey,
        ),
      ),
  );

  reg(
    "aws_cost_list",
    `AWS spend from Cost Explorer (get-cost-and-usage) as cost rows: {items: [{date, amount, currency, groups: [{name, value}], attributes: {end, estimated, unit?}}], nextCursor, skipped}. ${CE_CHARGE} Window: sinceMs/untilMs (default the last 30 days, at most 400; AWS keeps the current month plus 13). groupBy: up to 2 of {type: DIMENSION|TAG|COST_CATEGORY, key}; a group is named by the dimension key, 'tag:<key>' or 'cost_category:<key>', and an untagged value is null. services narrows to those Cost Explorer service names. A usage metric has no currency; its unit is attributes.unit. A row whose amount is not a number is skipped and counted.`,
    z.object({
      sinceMs: epochMs.optional(),
      untilMs: epochMs.optional(),
      granularity: z.enum(["DAILY", "MONTHLY"]).default("DAILY"),
      metric: z.enum(CE_METRICS).default("UnblendedCost"),
      groupBy: z.array(groupBySchema).max(2).optional(),
      services: z.array(awsCliArg.max(1024)).min(1).max(10).optional(),
      cursor: awsCliArg.max(8192).optional(),
    }),
    async (p) => {
      const window = costWindow(p.sinceMs, p.untilMs, deps.now(), {
        defaultDays: 30,
        maxDays: 400,
      });
      const groupBy = p.groupBy ?? [];
      const files: Record<string, unknown> = {};
      if (groupBy.length > 0) files["groupBy"] = groupBy.map((g) => ({ Type: g.type, Key: g.key }));
      if (p.services !== undefined) {
        files["filter"] = {
          Dimensions: { Key: "SERVICE", Values: p.services, MatchOptions: ["EQUALS"] },
        };
      }
      const reply = await withScratchJson(files, (urls) =>
        deps.run([
          "ce",
          "get-cost-and-usage",
          ...COST_REGION,
          "--time-period",
          `Start=${cliDay(window.startMs ?? 0)},End=${cliEndDay(window.endMs)}`,
          "--granularity",
          p.granularity,
          "--metrics",
          p.metric,
          ...(urls["groupBy"] === undefined ? [] : ["--group-by", urls["groupBy"]]),
          ...(urls["filter"] === undefined ? [] : ["--filter", urls["filter"]]),
          ...(p.cursor === undefined ? [] : ["--next-page-token", p.cursor]),
        ]),
      );
      return jsonResult(ceCostRows(reply, p.metric, groupBy));
    },
  );

  const budgetScope = (p: { name: string }) => ({ kind: "budget", value: p.name });

  registerWriteTool(
    "aws_budget_create",
    { mutates: "aws.budget.create", recoverable: true, scopeTargetOf: budgetScope },
    "Create an AWS cost budget: a limit of amount in currency (required, never assumed) per timeUnit (DAILY, MONTHLY, QUARTERLY, ANNUALLY; default MONTHLY), with up to 5 alerts, each a percentage of the limit (ACTUAL or FORECASTED spend) emailed to up to 10 addresses. Returns {ok, name}. Undone by aws_budget_delete.",
    z.object({
      name: budgetName,
      amount: budgetAmount,
      currency: currencyCode,
      timeUnit: z.enum(BUDGET_TIME_UNITS).default("MONTHLY"),
      alerts: z.array(budgetAlert).min(1).max(5).optional(),
    }),
    async (p) => {
      const account = await accountId();
      const files: Record<string, unknown> = { budget: budgetDocument(p) };
      if (p.alerts !== undefined) files["notifications"] = notificationsDocument(p.alerts);
      await withScratchJson(files, (urls) =>
        deps.runOk([
          "budgets",
          "create-budget",
          "--account-id",
          account,
          "--budget",
          urls["budget"] ?? "",
          ...(urls["notifications"] === undefined
            ? []
            : ["--notifications-with-subscribers", urls["notifications"]]),
        ]),
      );
      return jsonResult({ ok: true, name: p.name });
    },
  );

  const needsAChange = (p: { amount?: number | undefined; timeUnit?: string | undefined }) =>
    p.amount === undefined && p.timeUnit === undefined ? "give amount or timeUnit" : undefined;

  registerWriteTool(
    "aws_budget_update",
    {
      mutates: "aws.budget.update",
      recoverable: true,
      capturePreState: async (p) => describeBudget(p.name),
      scopeTargetOf: budgetScope,
      refuseBefore: needsAChange,
    },
    "Change an AWS budget's limit amount (in its own currency) or timeUnit. The budget is read and sent back whole (update-budget replaces it), so its filters and period are kept; AWS resets its calculated spend until new usage data arrives. A budget with planned limits per period cannot have its amount set here. Returns {ok, name}.",
    z.object({
      name: budgetName,
      amount: budgetAmount.optional(),
      timeUnit: z.enum(BUDGET_TIME_UNITS).optional(),
    }),
    async (p) => {
      const refusal = needsAChange(p);
      if (refusal !== undefined) throw new Error(refusal);
      const current = await describeBudget(p.name);
      const next = updatedBudgetDocument(current, p);
      const account = await accountId();
      await withScratchJson({ budget: next }, (urls) =>
        deps.runOk([
          "budgets",
          "update-budget",
          "--account-id",
          account,
          "--new-budget",
          urls.budget,
        ]),
      );
      return jsonResult({ ok: true, name: p.name });
    },
  );

  registerWriteTool(
    "aws_budget_delete",
    {
      mutates: "aws.budget.delete",
      // Deleting a budget deletes its notifications and subscribers too; the budget is recorded
      // first so it can be made again, but its alert history cannot.
      recoverable: false,
      capturePreState: async (p) => describeBudget(p.name),
      scopeTargetOf: budgetScope,
    },
    "Delete an AWS budget, with its alerts and their subscribers. Returns {ok, name}.",
    z.object({ name: budgetName }),
    async (p) => {
      await deps.runOk([
        "budgets",
        "delete-budget",
        "--account-id",
        await accountId(),
        "--budget-name",
        p.name,
      ]);
      return jsonResult({ ok: true, name: p.name });
    },
  );

  /** One record of a `--<kind>-arn-list` read, raw, or "<what> not found". */
  async function oneByArn(
    command: string,
    flag: string,
    key: string,
    arn: string,
    what: string,
  ): Promise<Record<string, unknown>> {
    const reply = await deps.run(["ce", command, ...COST_REGION, flag, arn]);
    const list = isRecord(reply) ? reply[key] : undefined;
    const found = Array.isArray(list) ? list.find((r) => isRecord(r)) : undefined;
    if (!isRecord(found)) throw new Error(`${what} not found`);
    return found;
  }
  const getMonitor = (arn: string) =>
    oneByArn(
      "get-anomaly-monitors",
      "--monitor-arn-list",
      "AnomalyMonitors",
      arn,
      "anomaly monitor",
    );
  const getSubscription = (arn: string) =>
    oneByArn(
      "get-anomaly-subscriptions",
      "--subscription-arn-list",
      "AnomalySubscriptions",
      arn,
      "anomaly subscription",
    );

  /** The ARN a create replied with, or an error naming the command. */
  function arnFrom(reply: unknown, key: string, command: string): string {
    const arn = isRecord(reply) ? reply[key] : undefined;
    if (typeof arn !== "string" || arn === "")
      throw new Error(`unexpected reply from aws ce ${command}`);
    return arn;
  }

  registerWriteTool(
    "aws_cost_anomaly_monitor_create",
    {
      mutates: "aws.cost.anomaly_monitor.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "anomaly-monitor", value: p.name }),
      refuseBefore: (p) => refusalOf(() => monitorDocument(p)),
    },
    "Create a Cost Explorer anomaly monitor: AWS-managed over a dimension (SERVICE, LINKED_ACCOUNT, or TAG / COST_CATEGORY with its key), or custom over up to 10 linkedAccounts — exactly one of dimension or linkedAccounts. Returns {ok, monitorArn}; the write scope names a new monitor by its name, and later changes by this ARN. Undone by aws_cost_anomaly_monitor_delete.",
    z.object({
      name: anomalyName,
      dimension: z.enum(MONITOR_DIMENSIONS).optional(),
      key: awsCliArg.max(1024).optional(),
      linkedAccounts: z.array(accountIdArg).min(1).max(10).optional(),
    }),
    async (p) => {
      const doc = monitorDocument(p);
      const reply = await withScratchJson({ monitor: doc }, (urls) =>
        deps.run([
          "ce",
          "create-anomaly-monitor",
          ...COST_REGION,
          "--anomaly-monitor",
          urls.monitor,
        ]),
      );
      return jsonResult({
        ok: true,
        monitorArn: arnFrom(reply, "MonitorArn", "create-anomaly-monitor"),
      });
    },
  );

  registerWriteTool(
    "aws_cost_anomaly_monitor_update",
    {
      mutates: "aws.cost.anomaly_monitor.update",
      recoverable: true,
      capturePreState: async (p) => getMonitor(p.monitorArn),
      scopeTargetOf: (p) => ({ kind: "anomaly-monitor", value: p.monitorArn }),
    },
    "Rename a Cost Explorer anomaly monitor (its name is all AWS lets change). Returns {ok, monitorArn}.",
    z.object({ monitorArn, name: anomalyName }),
    async (p) => {
      await deps.run([
        "ce",
        "update-anomaly-monitor",
        ...COST_REGION,
        "--monitor-arn",
        p.monitorArn,
        "--monitor-name",
        p.name,
      ]);
      return jsonResult({ ok: true, monitorArn: p.monitorArn });
    },
  );

  registerWriteTool(
    "aws_cost_anomaly_monitor_delete",
    {
      mutates: "aws.cost.anomaly_monitor.delete",
      // A new monitor can be made from the recorded one, but it starts learning again.
      recoverable: false,
      capturePreState: async (p) => getMonitor(p.monitorArn),
      scopeTargetOf: (p) => ({ kind: "anomaly-monitor", value: p.monitorArn }),
    },
    "Delete a Cost Explorer anomaly monitor. Returns {ok, monitorArn}.",
    z.object({ monitorArn }),
    async (p) => {
      await deps.runOk([
        "ce",
        "delete-anomaly-monitor",
        ...COST_REGION,
        "--monitor-arn",
        p.monitorArn,
      ]);
      return jsonResult({ ok: true, monitorArn: p.monitorArn });
    },
  );

  registerWriteTool(
    "aws_cost_anomaly_subscription_create",
    {
      mutates: "aws.cost.anomaly_subscription.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "anomaly-subscription", value: p.name }),
      refuseBefore: (p) =>
        subscriberProblem(p.frequency, p.emails, p.snsTopicArn) ??
        refusalOf(() => subscriptionDocument(p)),
    },
    "Subscribe to a Cost Explorer anomaly monitor's alerts: IMMEDIATE alerts go to an SNS topic (snsTopicArn), DAILY and WEEKLY summaries to up to 10 emails. An alert fires when the anomaly's total impact is at least thresholdAbsolute (in the account's currency), or at least thresholdPercent of the expected spend; give one, or both and both must be met. Returns {ok, subscriptionArn}; the write scope names a new subscription by its name, and later changes by this ARN. Undone by aws_cost_anomaly_subscription_delete.",
    z.object({
      name: anomalyName,
      monitorArns: z.array(monitorArn).min(1).max(10),
      frequency: z.enum(FREQUENCIES),
      emails: z.array(email).min(1).max(10).optional(),
      snsTopicArn: snsTopicArn.optional(),
      thresholdAbsolute: impactAmount.optional(),
      thresholdPercent: impactAmount.optional(),
    }),
    async (p) => {
      const problem = subscriberProblem(p.frequency, p.emails, p.snsTopicArn);
      if (problem !== undefined) throw new Error(problem);
      const doc = subscriptionDocument(p);
      const reply = await withScratchJson({ subscription: doc }, (urls) =>
        deps.run([
          "ce",
          "create-anomaly-subscription",
          ...COST_REGION,
          "--anomaly-subscription",
          urls.subscription,
        ]),
      );
      return jsonResult({
        ok: true,
        subscriptionArn: arnFrom(reply, "SubscriptionArn", "create-anomaly-subscription"),
      });
    },
  );

  const subscriptionChange = z.object({
    subscriptionArn,
    name: anomalyName.optional(),
    frequency: z.enum(FREQUENCIES).optional(),
    monitorArns: z.array(monitorArn).min(1).max(10).optional(),
    emails: z.array(email).min(1).max(10).optional(),
    snsTopicArn: snsTopicArn.optional(),
    thresholdAbsolute: impactAmount.optional(),
    thresholdPercent: impactAmount.optional(),
  });
  type SubscriptionChange = z.infer<typeof subscriptionChange>;

  const nothingToChange = (p: SubscriptionChange): string | undefined =>
    [
      p.name,
      p.frequency,
      p.monitorArns,
      p.emails,
      p.snsTopicArn,
      p.thresholdAbsolute,
      p.thresholdPercent,
    ].every((v) => v === undefined)
      ? "nothing to change: give a name, frequency, monitorArns, subscribers or a threshold"
      : undefined;

  /** Why the change would leave the subscription unable to deliver, read against the current one. */
  async function deliveryProblem(p: SubscriptionChange): Promise<string | undefined> {
    const newSubscribers = p.emails !== undefined || p.snsTopicArn !== undefined;
    if (p.frequency === undefined && !newSubscribers) return undefined;
    const now = await getSubscription(p.subscriptionArn);
    const subs = Array.isArray(now["Subscribers"]) ? now["Subscribers"].filter(isRecord) : [];
    const currentEmails = subs
      .filter((s) => s["Type"] === "EMAIL" && typeof s["Address"] === "string")
      .map((s) => String(s["Address"]));
    const currentSns = subs.find((s) => s["Type"] === "SNS")?.["Address"];
    const emails = newSubscribers ? p.emails : currentEmails.length > 0 ? currentEmails : undefined;
    const sns = newSubscribers
      ? p.snsTopicArn
      : typeof currentSns === "string"
        ? currentSns
        : undefined;
    const frequency = p.frequency ?? (typeof now["Frequency"] === "string" ? now["Frequency"] : "");
    return subscriberProblem(frequency, emails, sns);
  }

  registerWriteTool(
    "aws_cost_anomaly_subscription_update",
    {
      mutates: "aws.cost.anomaly_subscription.update",
      recoverable: true,
      capturePreState: async (p) => getSubscription(p.subscriptionArn),
      scopeTargetOf: (p) => ({ kind: "anomaly-subscription", value: p.subscriptionArn }),
      refuseBefore: (p) =>
        nothingToChange(p) ??
        (p.frequency !== undefined && (p.emails !== undefined || p.snsTopicArn !== undefined)
          ? subscriberProblem(p.frequency, p.emails, p.snsTopicArn)
          : undefined),
    },
    "Change a Cost Explorer anomaly subscription; only the fields given change. A new frequency or new subscribers are checked against the rest of the subscription (IMMEDIATE alerts go to an SNS topic, DAILY and WEEKLY to email). A new threshold replaces the old one. Returns {ok, subscriptionArn}.",
    subscriptionChange,
    async (p) => {
      const problem = nothingToChange(p) ?? (await deliveryProblem(p));
      if (problem !== undefined) throw new Error(problem);
      const files: Record<string, unknown> = {};
      if (p.emails !== undefined || p.snsTopicArn !== undefined) {
        files["subscribers"] = subscribersDocument(p.emails, p.snsTopicArn);
      }
      if (p.thresholdAbsolute !== undefined || p.thresholdPercent !== undefined) {
        files["threshold"] = thresholdExpression({
          absolute: p.thresholdAbsolute,
          percent: p.thresholdPercent,
        });
      }
      await withScratchJson(files, (urls) =>
        deps.run([
          "ce",
          "update-anomaly-subscription",
          ...COST_REGION,
          "--subscription-arn",
          p.subscriptionArn,
          ...(p.name === undefined ? [] : ["--subscription-name", p.name]),
          ...(p.frequency === undefined ? [] : ["--frequency", p.frequency]),
          ...(p.monitorArns === undefined ? [] : ["--monitor-arn-list", ...p.monitorArns]),
          ...(urls["subscribers"] === undefined ? [] : ["--subscribers", urls["subscribers"]]),
          ...(urls["threshold"] === undefined ? [] : ["--threshold-expression", urls["threshold"]]),
        ]),
      );
      return jsonResult({ ok: true, subscriptionArn: p.subscriptionArn });
    },
  );

  registerWriteTool(
    "aws_cost_anomaly_subscription_delete",
    {
      mutates: "aws.cost.anomaly_subscription.delete",
      recoverable: false,
      capturePreState: async (p) => getSubscription(p.subscriptionArn),
      scopeTargetOf: (p) => ({ kind: "anomaly-subscription", value: p.subscriptionArn }),
    },
    "Delete a Cost Explorer anomaly subscription; its subscribers stop receiving alerts. Returns {ok, subscriptionArn}.",
    z.object({ subscriptionArn }),
    async (p) => {
      await deps.runOk([
        "ce",
        "delete-anomaly-subscription",
        ...COST_REGION,
        "--subscription-arn",
        p.subscriptionArn,
      ]);
      return jsonResult({ ok: true, subscriptionArn: p.subscriptionArn });
    },
  );

  const tagStatuses = z
    .array(z.object({ key: awsCliArg.max(1024), status: z.enum(["Active", "Inactive"]) }))
    .min(1)
    .max(20)
    .refine((tags) => new Set(tags.map((t) => t.key)).size === tags.length, {
      message: "a tag key may appear once",
    });

  registerWriteTool(
    "aws_cost_allocation_tag_update",
    {
      mutates: "aws.cost.allocation_tag.update",
      // Each key can be set back to its other status; the change reaches Cost Explorer's grouping
      // only from the next refresh, up to 24 hours later.
      recoverable: true,
      scopeTargetOf: (p) => ({
        kind: "cost-allocation-tag",
        value: p.tags.map((t) => t.key).join(","),
      }),
      scopeTargetsOf: (p) => p.tags.map((t) => ({ kind: "cost-allocation-tag", value: t.key })),
    },
    "Activate or deactivate up to 20 cost-allocation tag keys ({key, status: Active | Inactive}), the keys Cost Explorer and budgets can group and filter by. A change shows in cost data only from AWS's next refresh, up to 24 hours later, and never for past costs. Returns {ok, errors}: the keys AWS could not change, with its code and message.",
    z.object({ tags: tagStatuses }),
    async (p) => {
      const reply = await withScratchJson(
        { statuses: p.tags.map((t) => ({ TagKey: t.key, Status: t.status })) },
        (urls) =>
          deps.run([
            "ce",
            "update-cost-allocation-tags-status",
            ...COST_REGION,
            "--cost-allocation-tags-status",
            urls.statuses,
          ]),
      );
      const raw = isRecord(reply) && Array.isArray(reply["Errors"]) ? reply["Errors"] : [];
      const errors = raw.filter(isRecord).map((e) => ({
        key: typeof e["TagKey"] === "string" ? e["TagKey"] : null,
        code: typeof e["Code"] === "string" ? e["Code"] : null,
        message: typeof e["Message"] === "string" ? e["Message"] : null,
      }));
      return jsonResult({ ok: true, errors });
    },
  );
}
