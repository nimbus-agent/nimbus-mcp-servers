/**
 * The gcp connector's cost tools: spend from the BigQuery billing export, Billing Budget API
 * budgets and Recommender cost recommendations, in the cost kit's shapes. Registered by
 * `registerGcpTools` with its own two registrars, so every write here goes through the same consent
 * gate as the connector's other writes. Design: docs/superpowers/specs/2026-12-20-cost-connectors-design.md
 * (step 3); plan: docs/superpowers/plans/2026-12-21-cost-step-3-gcp.md.
 *
 * These tools call Google's REST APIs over HTTPS (`google-api.ts`), not the gcloud CLI.
 */
import { z } from "zod";
import type { WriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { cliDay, cliEndDay, costWindow, MAX_EPOCH_MS } from "../../../shared/cost-kit.ts";
import type { createZodToolRegistrar } from "../../../shared/mcp-tool-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import {
  decodeCursor,
  type ExportCursor,
  type ExportGroup,
  encodeCursor,
  exportGroups,
  exportRows,
  exportSql,
  partitionOf,
} from "./billing-export.ts";
import {
  type BudgetChange,
  budgetPage,
  budgetPatch,
  budgetRefusal,
  CALENDAR_PERIODS,
  createBudgetBody,
  SPEND_BASES,
  toBudget,
} from "./budgets.ts";
import {
  BILLING_ACCOUNT_RECOMMENDER,
  billingAccountId,
  bqJobId,
  bqLocation,
  budgetResourceName,
  costRecommender,
  encodedName,
  exportTable,
  isoDay,
  location,
  notificationChannel,
  projectId,
  projectNumber,
  recommendationName,
  recommenderParent,
  stateMetadata,
} from "./gcp-paths.ts";
import { GoogleApiError, type GoogleCall, googleClient } from "./google-api.ts";
import { RECOMMENDATION_STATES, recommendationPage, toRecommendation } from "./recommender.ts";

const GIB = 1024 ** 3;
const DEFAULT_BYTES = 10 * GIB;
const BYTES_CEILING = 100 * GIB;
const ENV_BYTES_MAX = 1024 * GIB;
const BYTES_ENV = "NIMBUS_MCP_GCP_MAX_BYTES_BILLED";
const QUERY_TIMEOUT_MS = 90_000;
const PAGE_ROWS = "1000";
const JOB_WAIT_MS = "60000";

export interface GcpCostToolDeps {
  readonly google: GoogleCall;
  readonly now: () => number;
}

const epochMs = z.number().int().nonnegative().max(MAX_EPOCH_MS);
const cursor = z.string().min(1).max(4096);
const budgetAmount = z.number().positive().max(1e12);
const currencyCode = z.string().regex(/^[A-Z]{3}$/, "a currency is three capital letters");
const budgetThreshold = z.object({
  percent: z.number().min(0).max(1000),
  basis: z.enum(SPEND_BASES).optional(),
});

/** A GoogleApiError as the caller should read it; any other error is passed on as it is. */
export function googleFailure(e: unknown): never {
  if (e instanceof GoogleApiError && e.status === 429) {
    const wait =
      e.retryAfterSeconds === null
        ? "try again later"
        : `try again in ${String(e.retryAfterSeconds)} seconds`;
    throw new Error(`Google is throttling these requests (429): ${wait}`);
  }
  throw e;
}

/** A 404 as "not found" in the caller's words; anything else as {@link googleFailure} reads it. */
export async function googleOrNotFound<T>(fn: () => Promise<T>, notFound: string): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof GoogleApiError && e.status === 404) throw new Error(notFound);
    return googleFailure(e);
  }
}

export async function googleOrExplain<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    return googleFailure(e);
  }
}

const bytesText = (n: number): string =>
  n % GIB === 0 ? `${String(n / GIB)} GiB` : `${String(n)} bytes`;

/** The most one query may bill: 100 GiB, or the operator's own ceiling, read at call time. */
function bytesCeiling(): number {
  const raw = (process.env[BYTES_ENV] ?? "").trim();
  if (raw === "") return BYTES_CEILING;
  const n = /^\d{1,16}$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(n) || n < 1 || n > ENV_BYTES_MAX) {
    throw new Error(
      `${BYTES_ENV} must be a whole number of bytes from 1 to ${String(ENV_BYTES_MAX)} (1 TiB)`,
    );
  }
  return n;
}

/**
 * An etag that no longer matches: a 409 (ABORTED) or a 412, or a 400 FAILED_PRECONDITION, which is
 * how Google's JSON APIs send FAILED_PRECONDITION.
 */
const isConflict = (e: unknown): e is GoogleApiError =>
  e instanceof GoogleApiError &&
  (e.status === 409 ||
    e.status === 412 ||
    (e.status === 400 && e.reason === "FAILED_PRECONDITION"));

const isBytesRefusal = (e: unknown): boolean =>
  e instanceof GoogleApiError &&
  e.status === 400 &&
  (e.reason === "bytesBilledLimitExceeded" || /bytes billed/i.test(e.message));

const stringParam = (name: string, value: string) => ({
  name,
  parameterType: { type: "STRING" as const },
  parameterValue: { value },
});

/** The page a query reply makes: rows and a cursor, or a pending marker while the job runs. */
function replyPage(
  reply: unknown,
  job: Omit<ExportCursor, "pageToken" | "jobId"> & { jobId: string | null },
) {
  const r = typeof reply === "object" && reply !== null ? (reply as Record<string, unknown>) : {};
  const ref =
    typeof r["jobReference"] === "object" && r["jobReference"] !== null
      ? (r["jobReference"] as Record<string, unknown>)
      : {};
  const jobId = bqJobId.safeParse(ref["jobId"]).success ? (ref["jobId"] as string) : job.jobId;
  const loc = bqLocation.safeParse(ref["location"]);
  const location = loc.success ? loc.data : job.location;
  const next = (pageToken: string | null) =>
    jobId === null
      ? null
      : encodeCursor({ project: job.project, jobId, location, pageToken, groupBy: job.groupBy });
  if (r["jobComplete"] !== true) {
    if (jobId === null)
      throw new Error("BigQuery did not finish the query and returned no job id to poll");
    return { items: [], nextCursor: next(null), skipped: 0, pending: true };
  }
  const page = exportRows(reply, job.groupBy);
  const token = r["pageToken"];
  return { ...page, nextCursor: typeof token === "string" && token !== "" ? next(token) : null };
}

/**
 * The registrars come in one object, as `aws` passes them: the gateway's write scan follows a
 * registrar passed that way, and not one passed as a positional argument.
 */
export function registerGcpCostTools(
  registrars: {
    readonly reg: ReturnType<typeof createZodToolRegistrar>;
    readonly registerWriteTool: WriteToolRegistrar;
  },
  deps: GcpCostToolDeps = { google: googleClient(), now: Date.now },
): void {
  const { reg, registerWriteTool } = registrars;
  const { google } = deps;

  reg(
    "gcp_cost_list",
    `Spend from the Cloud Billing export to BigQuery, as daily or monthly cost rows, optionally grouped by up to two of service, sku, project, region, cost_type or label:<key>. Net spend (cost plus credits) by default. Each call without a cursor runs one BigQuery query, billed to jobProjectId (default: the table's project) at BigQuery's on-demand price ($6.25 per TiB scanned) and refused unless it scans at most maxBytesBilled (default 10 GiB; at most 100 GiB, or ${BYTES_ENV}). A query still running returns pending: true and a cursor to poll; pass nextCursor back for the next page.`,
    z.object({
      exportTable: exportTable.describe("The export table, project.dataset.table."),
      jobProjectId: projectId
        .optional()
        .describe("The project the query job runs and is billed in."),
      sinceMs: epochMs.optional(),
      untilMs: epochMs.optional(),
      granularity: z.enum(["Daily", "Monthly"]).optional(),
      groupBy: exportGroups.optional(),
      basis: z.enum(["net", "gross"]).optional(),
      maxBytesBilled: z.number().int().positive().max(ENV_BYTES_MAX).optional(),
      cursor: cursor.optional(),
    }),
    async (p) => {
      const [tableProject = "", dataset = "", table = ""] = p.exportTable.split(".");
      const jobProject = p.jobProjectId ?? tableProject;
      if (p.cursor !== undefined) {
        const c = decodeCursor(p.cursor);
        if (c.project !== jobProject)
          throw new Error("the cursor is not one this tool returned for this job project");
        const query: Record<string, string> = { maxResults: PAGE_ROWS, timeoutMs: JOB_WAIT_MS };
        if (c.location !== null) query["location"] = c.location;
        if (c.pageToken !== null) query["pageToken"] = c.pageToken;
        let reply: unknown;
        try {
          reply = (
            await google(
              "bigquery",
              "GET",
              `/bigquery/v2/projects/${c.project}/queries/${c.jobId}`,
              query,
              undefined,
              {
                timeoutMs: QUERY_TIMEOUT_MS,
              },
            )
          ).body;
        } catch (e) {
          if (e instanceof GoogleApiError && e.status === 404) {
            throw new Error("the query job has expired or was not found; run the query again");
          }
          return googleFailure(e);
        }
        return jsonResult(replyPage(reply, c));
      }

      const ceiling = bytesCeiling();
      const bytes = p.maxBytesBilled ?? Math.min(DEFAULT_BYTES, ceiling);
      if (bytes > ceiling) {
        throw new Error(
          `maxBytesBilled may not exceed ${bytesText(ceiling)}; set ${BYTES_ENV} to a higher ceiling (up to 1 TiB)`,
        );
      }
      const { startMs, endMs } = costWindow(p.sinceMs, p.untilMs, deps.now(), {
        defaultDays: 30,
        maxDays: 366,
      });
      const groupBy: readonly ExportGroup[] = p.groupBy ?? [];

      let meta: unknown;
      try {
        meta = (
          await google(
            "bigquery",
            "GET",
            `/bigquery/v2/projects/${tableProject}/datasets/${dataset}/tables/${table}`,
            {},
          )
        ).body;
      } catch (e) {
        if (e instanceof GoogleApiError && e.status === 404) {
          throw new Error(
            `the export table ${p.exportTable} was not found; check its project, dataset and name`,
          );
        }
        if (e instanceof GoogleApiError && e.status === 403) {
          throw new Error(
            `no access to the export table ${p.exportTable}: the identity needs bigquery.tables.get and bigquery.tables.getData on it, and bigquery.jobs.create in ${jobProject}`,
          );
        }
        return googleFailure(e);
      }
      const metaLoc = bqLocation.safeParse((meta as Record<string, unknown> | null)?.["location"]);
      const location = metaLoc.success ? metaLoc.data : null;
      const { sql, params } = exportSql(
        p.exportTable,
        partitionOf(meta),
        groupBy,
        p.granularity ?? "Daily",
        p.basis ?? "net",
      );
      let reply: unknown;
      try {
        reply = (
          await google(
            "bigquery",
            "POST",
            `/bigquery/v2/projects/${jobProject}/queries`,
            {},
            {
              query: sql,
              useLegacySql: false,
              parameterMode: "NAMED",
              queryParameters: [
                stringParam("start", cliDay(startMs ?? endMs)),
                stringParam("end", cliEndDay(endMs)),
                ...params,
              ],
              maximumBytesBilled: String(bytes),
              timeoutMs: Number(JOB_WAIT_MS),
              maxResults: Number(PAGE_ROWS),
              ...(location === null ? {} : { location }),
            },
            { timeoutMs: QUERY_TIMEOUT_MS },
          )
        ).body;
      } catch (e) {
        if (isBytesRefusal(e)) {
          throw new Error(
            `the query would scan more than maxBytesBilled (${bytesText(bytes)}), so BigQuery refused it before it ran and nothing was billed; narrow the window or raise maxBytesBilled`,
          );
        }
        return googleFailure(e);
      }
      return jsonResult(replyPage(reply, { project: jobProject, jobId: null, location, groupBy }));
    },
  );

  reg(
    "gcp_budget_list",
    "List a billing account's budgets (Billing Budget API), in the cost kit's budget shape plus displayName. The API reports no spend: actualSpend and forecastedSpend are always null; read spend with gcp_cost_list. projectId lists only the budgets scoped to that project. Pass nextCursor back for the next page.",
    z.object({
      billingAccountId,
      projectId: projectId.optional(),
      cursor: cursor.optional(),
    }),
    async (p) => {
      const query: Record<string, string> = { pageSize: "100" };
      if (p.cursor !== undefined) query["pageToken"] = p.cursor;
      if (p.projectId !== undefined) query["scope"] = `projects/${p.projectId}`;
      const reply = await googleOrExplain(() =>
        google("billingbudgets", "GET", `/v1/billingAccounts/${p.billingAccountId}/budgets`, query),
      );
      return jsonResult(budgetPage(reply.body));
    },
  );

  reg(
    "gcp_budget_get",
    "Read one budget by its full name (billingAccounts/<account>/budgets/<id>), in the cost kit's budget shape plus displayName. The API reports no spend: actualSpend and forecastedSpend are always null.",
    z.object({ budget: budgetResourceName }),
    async (p) => {
      const reply = await googleOrNotFound(
        () => google("billingbudgets", "GET", `/v1/${encodedName(p.budget)}`, {}),
        `no budget ${p.budget}`,
      );
      const b = toBudget(reply.body);
      if (b === null) throw new Error(`the budget ${p.budget} came back without a name`);
      return jsonResult(b);
    },
  );

  reg(
    "gcp_cost_recommendation_list",
    "List Recommender cost recommendations for one recommender in one location, in the cost kit's recommendation shape. Listing is per recommender and location: zonal recommenders (idle VMs, idle disks) take a zone such as us-central1-a, others a region or global. parent is projects/<id>, or billingAccounts/<id> for google.cloudbilling.commitment.SpendBasedCommitmentRecommender only. states defaults to ACTIVE. Pass nextCursor back for the next page.",
    z.object({
      parent: recommenderParent,
      location,
      recommender: costRecommender,
      states: z.array(z.enum(RECOMMENDATION_STATES)).min(1).max(5).optional(),
      cursor: cursor.optional(),
    }),
    async (p) => {
      if (
        p.parent.startsWith("billingAccounts/") &&
        p.recommender !== BILLING_ACCOUNT_RECOMMENDER
      ) {
        throw new Error(
          `a billing account parent lists only ${BILLING_ACCOUNT_RECOMMENDER}; use projects/<id> for ${p.recommender}`,
        );
      }
      const states = [...new Set(p.states ?? ["ACTIVE"])];
      const query: Record<string, string> = {
        pageSize: "50",
        filter: states.map((s) => `stateInfo.state = ${s}`).join(" OR "),
      };
      if (p.cursor !== undefined) query["pageToken"] = p.cursor;
      const reply = await googleOrExplain(() =>
        google(
          "recommender",
          "GET",
          `/v1/${p.parent}/locations/${p.location}/recommenders/${p.recommender}/recommendations`,
          query,
        ),
      );
      return jsonResult(recommendationPage(reply.body));
    },
  );

  reg(
    "gcp_recommendation_get",
    "Read one cost recommendation by its full name (projects/<p>/locations/<l>/recommenders/<r>/recommendations/<id>), in the cost kit's recommendation shape.",
    z.object({ recommendation: recommendationName }),
    async (p) => {
      const reply = await googleOrNotFound(
        () => google("recommender", "GET", `/v1/${encodedName(p.recommendation)}`, {}),
        `no recommendation ${p.recommendation}`,
      );
      const rec = toRecommendation(reply.body);
      if (rec === null)
        throw new Error(`the recommendation ${p.recommendation} came back without a name`);
      return jsonResult(rec);
    },
  );

  const budgetTarget = (p: { budget: string }) => ({ kind: "budget", value: p.budget });
  const refuseBudget = (c: BudgetChange, kind: "create" | "update"): void => {
    const why = budgetRefusal(c, kind);
    if (why !== undefined) throw new Error(why);
  };
  const readBudget = async (budget: string): Promise<Record<string, unknown>> => {
    const { body } = await googleOrNotFound(
      () => google("billingbudgets", "GET", `/v1/${encodedName(budget)}`, {}),
      `no budget ${budget}`,
    );
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  };

  registerWriteTool(
    "gcp_budget_create",
    {
      mutates: "gcp.budget.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "billing-account", value: p.billingAccountId }),
      refuseBefore: (p) => budgetRefusal(p, "create"),
    },
    "Create a budget on a Cloud Billing account (Billing Budget API): either a fixed amount in the account's currency, or lastPeriodAmount: true to follow last period's spend; per calendarPeriod (MONTH default, QUARTER or YEAR) or a customPeriod (startDate, optional endDate, both inclusive); optionally limited to projectNumbers (Google takes project NUMBERS here, not ids); with 1-10 thresholds, each a percent (0-1000) of CURRENT_SPEND (default) or FORECASTED_SPEND, and up to 5 Cloud Monitoring notification channels. Returns {ok, budget} with the new budget's name. Undone by gcp_budget_delete.",
    z.object({
      billingAccountId,
      displayName: z.string().min(1).max(60),
      amount: budgetAmount.optional(),
      currency: currencyCode.optional(),
      lastPeriodAmount: z.literal(true).optional(),
      calendarPeriod: z.enum(CALENDAR_PERIODS).optional(),
      customPeriod: z.object({ startDate: isoDay, endDate: isoDay.optional() }).optional(),
      projectNumbers: z.array(projectNumber).min(1).max(100).optional(),
      thresholds: z.array(budgetThreshold).min(1).max(10),
      notificationChannels: z.array(notificationChannel).max(5).optional(),
    }),
    async (p) => {
      refuseBudget(p, "create");
      const reply = await googleOrExplain(() =>
        google(
          "billingbudgets",
          "POST",
          `/v1/billingAccounts/${p.billingAccountId}/budgets`,
          {},
          createBudgetBody(p),
        ),
      );
      return jsonResult({ ok: true, budget: toBudget(reply.body)?.name ?? null });
    },
  );

  registerWriteTool(
    "gcp_budget_update",
    {
      mutates: "gcp.budget.update",
      recoverable: true,
      capturePreState: async (p) => readBudget(p.budget),
      scopeTargetOf: budgetTarget,
      refuseBefore: (p) => budgetRefusal(p, "update"),
    },
    "Change a budget's displayName, amount (with currency, or in the budget's own), thresholds (replacing all of them) or notificationChannels ([] removes them). The budget is read and only the fields given are written, with the etag read, so a budget changed by someone else in between is refused, not overwritten. Returns {ok, budget}.",
    z.object({
      budget: budgetResourceName,
      displayName: z.string().min(1).max(60).optional(),
      amount: budgetAmount.optional(),
      currency: currencyCode.optional(),
      thresholds: z.array(budgetThreshold).min(1).max(10).optional(),
      notificationChannels: z.array(notificationChannel).max(5).optional(),
    }),
    async (p) => {
      refuseBudget(p, "update");
      const { body, updateMask } = budgetPatch(await readBudget(p.budget), p);
      try {
        await google(
          "billingbudgets",
          "PATCH",
          `/v1/${encodedName(p.budget)}`,
          { updateMask },
          body,
        );
      } catch (e) {
        if (isConflict(e)) {
          throw new Error(`the budget changed since it was read; read it again (${e.message})`);
        }
        return googleFailure(e);
      }
      return jsonResult({ ok: true, budget: p.budget });
    },
  );

  registerWriteTool(
    "gcp_budget_delete",
    {
      mutates: "gcp.budget.delete",
      recoverable: false,
      capturePreState: async (p) => readBudget(p.budget),
      scopeTargetOf: budgetTarget,
    },
    "Delete a budget by its full name (billingAccounts/<account>/budgets/<id>). Its thresholds and notifications go with it; it cannot be restored, only created again. Returns {ok, budget}.",
    z.object({ budget: budgetResourceName }),
    async (p) => {
      await googleOrNotFound(
        () => google("billingbudgets", "DELETE", `/v1/${encodedName(p.budget)}`, {}),
        `no budget ${p.budget}`,
      );
      return jsonResult({ ok: true, budget: p.budget });
    },
  );

  const readRecommendation = async (name: string): Promise<Record<string, unknown>> => {
    const { body } = await googleOrNotFound(
      () => google("recommender", "GET", `/v1/${encodedName(name)}`, {}),
      `no recommendation ${name}`,
    );
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  };
  const FROM_ANY = ["ACTIVE", "CLAIMED", "SUCCEEDED", "FAILED"] as const;
  const MARKS = [
    {
      tool: "gcp_recommendation_mark_claimed",
      verb: "markClaimed",
      from: FROM_ANY,
      meaning: "you are acting on it",
    },
    {
      tool: "gcp_recommendation_mark_succeeded",
      verb: "markSucceeded",
      from: FROM_ANY,
      meaning: "it was applied",
    },
    {
      tool: "gcp_recommendation_mark_failed",
      verb: "markFailed",
      from: FROM_ANY,
      meaning: "applying it failed",
    },
    {
      tool: "gcp_recommendation_mark_dismissed",
      verb: "markDismissed",
      from: ["ACTIVE"],
      meaning: "it will not be acted on",
    },
  ] as const;

  /** A mark's write config. Its action type is passed as a literal, which the gateway's scan reads. */
  const markWrite = (mutates: string) => ({
    mutates,
    recoverable: false,
    capturePreState: async (p: { recommendation: string }) => readRecommendation(p.recommendation),
    scopeTargetOf: (p: { recommendation: string }) => ({
      kind: "recommendation",
      value: p.recommendation,
    }),
  });

  /** One mark's description and handler. */
  const markParts = (tool: (typeof MARKS)[number]["tool"]) => {
    const mark = MARKS.find((m) => m.tool === tool);
    if (mark === undefined) throw new Error(`no mark ${tool}`);
    const takesMetadata = mark.verb !== "markDismissed";
    const state = mark.verb.slice("mark".length).toUpperCase();
    const description = `Mark a cost recommendation ${state}: ${mark.meaning}. Allowed from ${mark.from.join(", ")} only. It is read first and marked with the etag read, so one changed in between is refused. Recommender has no way back to ACTIVE: this cannot be undone.${takesMetadata ? " stateMetadata (up to 10 key/value pairs) is stored with the state." : ""} Changes only the recommendation's state, never the resource. Returns {ok, recommendation, state}.`;
    const run = async (name: string, metadata: Record<string, string> | undefined) => {
      const current = await readRecommendation(name);
      const stateInfo = current["stateInfo"];
      const now =
        typeof stateInfo === "object" && stateInfo !== null
          ? (stateInfo as Record<string, unknown>)["state"]
          : undefined;
      if (typeof now !== "string" || !(mark.from as readonly string[]).includes(now)) {
        throw new Error(
          `the recommendation is ${typeof now === "string" ? now : "in an unknown state"}; ${mark.tool} applies only from ${mark.from.join(", ")}`,
        );
      }
      const etag = current["etag"];
      if (typeof etag !== "string" || etag === "") {
        throw new Error(
          "the recommendation came back without an etag, so it cannot be marked safely",
        );
      }
      let reply: unknown;
      try {
        reply = (
          await google(
            "recommender",
            "POST",
            `/v1/${encodedName(name)}:${mark.verb}`,
            {},
            { etag, ...(metadata === undefined ? {} : { stateMetadata: metadata }) },
          )
        ).body;
      } catch (e) {
        if (isConflict(e)) {
          throw new Error(
            `the recommendation changed since it was read; read it again (${e.message})`,
          );
        }
        return googleFailure(e);
      }
      return jsonResult({
        ok: true,
        recommendation: name,
        state: toRecommendation(reply)?.status ?? null,
      });
    };
    return { description, run };
  };

  // Each mark is registered by its literal id: the gateway's write scan reads the id from the call,
  // and an id read from a table (`mark.tool`) is one it cannot resolve.
  const withMetadata = z.object({
    recommendation: recommendationName,
    stateMetadata: stateMetadata.optional(),
  });
  const claimed = markParts("gcp_recommendation_mark_claimed");
  registerWriteTool(
    "gcp_recommendation_mark_claimed",
    markWrite("gcp.recommendation.mark_claimed"),
    claimed.description,
    withMetadata,
    (p) => claimed.run(p.recommendation, p.stateMetadata),
  );
  const succeeded = markParts("gcp_recommendation_mark_succeeded");
  registerWriteTool(
    "gcp_recommendation_mark_succeeded",
    markWrite("gcp.recommendation.mark_succeeded"),
    succeeded.description,
    withMetadata,
    (p) => succeeded.run(p.recommendation, p.stateMetadata),
  );
  const failed = markParts("gcp_recommendation_mark_failed");
  registerWriteTool(
    "gcp_recommendation_mark_failed",
    markWrite("gcp.recommendation.mark_failed"),
    failed.description,
    withMetadata,
    (p) => failed.run(p.recommendation, p.stateMetadata),
  );
  const dismissed = markParts("gcp_recommendation_mark_dismissed");
  registerWriteTool(
    "gcp_recommendation_mark_dismissed",
    markWrite("gcp.recommendation.mark_dismissed"),
    dismissed.description,
    z.object({ recommendation: recommendationName }),
    (p) => dismissed.run(p.recommendation, undefined),
  );
}
