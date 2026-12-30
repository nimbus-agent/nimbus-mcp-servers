/** Spend from the Cloud Billing export to BigQuery: one query per call, or a poll of its job. */
import { z } from "zod";
import { cliDay, cliEndDay, costWindow, MAX_EPOCH_MS } from "../../../../shared/cost-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  decodeCursor,
  type ExportCursor,
  type ExportGroup,
  encodeCursor,
  exportGroups,
  exportRows,
  exportSql,
  partitionOf,
} from "../billing-export.ts";
import { bqJobId, bqLocation, exportTable, projectId } from "../gcp-paths.ts";
import { GoogleApiError, type GoogleCall } from "../google-api.ts";
import { cursor, type GcpCostContext, googleFailure } from "./calls.ts";

const GIB = 1024 ** 3;
const DEFAULT_BYTES = 10 * GIB;
const BYTES_CEILING = 100 * GIB;
const ENV_BYTES_MAX = 1024 * GIB;
const BYTES_ENV = "NIMBUS_MCP_GCP_MAX_BYTES_BILLED";
const QUERY_TIMEOUT_MS = 90_000;
const PAGE_ROWS = "1000";
const JOB_WAIT_MS = "60000";

const epochMs = z.number().int().nonnegative().max(MAX_EPOCH_MS);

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

/** The next page, or the next poll, of a query job a previous call started. */
async function pollQuery(google: GoogleCall, given: string, jobProject: string) {
  const c = decodeCursor(given);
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
  return replyPage(reply, c);
}

/** The bytes one query may bill: the caller's, else the default, never above the ceiling. */
function billedBytes(requested: number | undefined): number {
  const ceiling = bytesCeiling();
  const bytes = requested ?? Math.min(DEFAULT_BYTES, ceiling);
  if (bytes > ceiling) {
    throw new Error(
      `maxBytesBilled may not exceed ${bytesText(ceiling)}; set ${BYTES_ENV} to a higher ceiling (up to 1 TiB)`,
    );
  }
  return bytes;
}

/** The export table's metadata, which says how it is partitioned and where it lives. */
async function tableMetadata(google: GoogleCall, exportTableName: string, jobProject: string) {
  const [tableProject = "", dataset = "", table = ""] = exportTableName.split(".");
  try {
    return (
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
        `the export table ${exportTableName} was not found; check its project, dataset and name`,
      );
    }
    if (e instanceof GoogleApiError && e.status === 403) {
      throw new Error(
        `no access to the export table ${exportTableName}: the identity needs bigquery.tables.get and bigquery.tables.getData on it, and bigquery.jobs.create in ${jobProject}`,
      );
    }
    return googleFailure(e);
  }
}

export function registerSpendReads({ reg, google, now }: GcpCostContext): void {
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
      const [tableProject = ""] = p.exportTable.split(".");
      const jobProject = p.jobProjectId ?? tableProject;
      if (p.cursor !== undefined) {
        return jsonResult(await pollQuery(google, p.cursor, jobProject));
      }

      const bytes = billedBytes(p.maxBytesBilled);
      const { startMs, endMs } = costWindow(p.sinceMs, p.untilMs, now(), {
        defaultDays: 30,
        maxDays: 366,
      });
      const groupBy: readonly ExportGroup[] = p.groupBy ?? [];

      const meta = await tableMetadata(google, p.exportTable, jobProject);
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
            { timeoutMs: QUERY_TIMEOUT_MS, read: true },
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
}
