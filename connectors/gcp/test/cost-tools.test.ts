import { describe, expect, test } from "bun:test";
import type { RecordedRequest } from "../../../scripts/connector-tool-harness.ts";
import { withEnv } from "../../../scripts/connector-tool-harness.ts";
import { setConnectorMode } from "../../../shared/connector-mode.ts";
import { apiCalls, BQ, google, keyEnv, PROJECT, TABLE, text, useGcpTools } from "./gcp-harness.ts";

const { tools } = useGcpTools(() => setConnectorMode("gateway"));

const TABLE_URL = `${BQ}/projects/${PROJECT}/datasets/billing/tables/gcp_billing_export_v1_01A2B3_C4D5E6_F7A8B9`;
const QUERIES_URL = `${BQ}/projects/${PROJECT}/queries`;
const DAY_MS = 86_400_000;
const UNTIL = Date.UTC(2026, 11, 1);
const SINCE = UNTIL - 30 * DAY_MS;
const GIB = 1024 ** 3;

const tableMeta = JSON.stringify({
  location: "US",
  timePartitioning: { type: "DAY", field: "usage_start_time" },
  schema: { fields: [{ name: "usage_start_time", type: "TIMESTAMP" }] },
});

const reply = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    jobComplete: true,
    jobReference: { projectId: PROJECT, jobId: "job_1", location: "US" },
    schema: {
      fields: [
        { name: "usage_day" },
        { name: "currency_code" },
        { name: "g0" },
        { name: "amount_sum" },
      ],
    },
    rows: [{ f: [{ v: "2026-11-30" }, { v: "USD" }, { v: "BigQuery" }, { v: "12.345678901" }] }],
    ...over,
  });

/** The standard two answers: the table's metadata, then the query reply. */
const answer =
  (query: string = reply()) =>
  (req: RecordedRequest) =>
    req.url.startsWith(TABLE_URL) ? tableMeta : req.url.startsWith(QUERIES_URL) ? query : undefined;

const body = (req: RecordedRequest | undefined): Record<string, unknown> =>
  JSON.parse(req?.body ?? "{}") as Record<string, unknown>;

const base = { exportTable: TABLE, sinceMs: SINCE, untilMs: UNTIL };

describe("gcp_cost_list", () => {
  test("reads the table, then sends one standard-SQL query, capped, with the window as named parameters", async () => {
    const http = google(answer());
    const out = JSON.parse(
      await text(() => tools().call("gcp_cost_list", { ...base, groupBy: ["service"] })),
    ) as unknown;
    expect(out).toEqual({
      items: [
        {
          date: "2026-11-30",
          amount: 12.345678901,
          currency: "USD",
          groups: [{ name: "service", value: "BigQuery" }],
        },
      ],
      nextCursor: null,
      skipped: 0,
    });
    const calls = apiCalls(http);
    expect(calls.map((c) => [c.method, c.url.split("?")[0]])).toEqual([
      ["GET", TABLE_URL],
      ["POST", QUERIES_URL],
    ]);
    const q = body(calls[1]);
    expect(q).toMatchObject({
      useLegacySql: false,
      maximumBytesBilled: String(10 * GIB),
      parameterMode: "NAMED",
      timeoutMs: 60000,
      maxResults: 1000,
      location: "US",
    });
    expect(q["queryParameters"]).toEqual([
      { name: "start", parameterType: { type: "STRING" }, parameterValue: { value: "2026-11-01" } },
      { name: "end", parameterType: { type: "STRING" }, parameterValue: { value: "2026-12-01" } },
    ]);
    expect(String(q["query"])).toContain(`\`${TABLE}\``);
    expect(calls.every((c) => c.redirect === "manual")).toBe(true);
  });

  test("a midnight untilMs excludes its day; a later one includes it", async () => {
    let http = google(answer());
    await text(() => tools().call("gcp_cost_list", { ...base, untilMs: UNTIL }));
    const endOf = (h: typeof http) =>
      (
        body(apiCalls(h)[1])["queryParameters"] as Array<{
          name: string;
          parameterValue: { value: string };
        }>
      ).find((p) => p.name === "end")?.parameterValue.value;
    expect(endOf(http)).toBe("2026-12-01");
    http = google(answer());
    await text(() => tools().call("gcp_cost_list", { ...base, untilMs: UNTIL + 1 }));
    expect(endOf(http)).toBe("2026-12-02");
  });

  test("Review Focus 1: a hostile table or label key is refused at the schema, before any request", async () => {
    const http = google(() => undefined);
    for (const args of [
      { ...base, exportTable: "my-project.billing.t` WHERE 1=1 --" },
      { ...base, exportTable: "my-project.billing.t; DROP TABLE x" },
      { ...base, exportTable: "other-project:billing.t" },
      { ...base, groupBy: ["label:team' OR '1'='1"] },
      { ...base, groupBy: ["service", "sku", "project"] },
      { ...base, groupBy: ["service", "service"] },
      { ...base, jobProjectId: "evil/../x" },
    ]) {
      const msg = await text(() => tools().call("gcp_cost_list", args));
      expect(msg).toMatch(
        /invalid|not an export table|not a label key|not a project id|at most|twice/i,
      );
    }
    expect(apiCalls(http)).toHaveLength(0);
  });

  test("Review Focus 3: the bytes cap — a default, a ceiling, an env override, and the refusal read plainly", async () => {
    expect(
      await text(() => tools().call("gcp_cost_list", { ...base, maxBytesBilled: 100 * GIB + 1 })),
    ).toContain("100 GiB");
    const http = google(answer());
    await withEnv({ NIMBUS_MCP_GCP_MAX_BYTES_BILLED: String(200 * GIB) }, () =>
      text(() => tools().call("gcp_cost_list", { ...base, maxBytesBilled: 150 * GIB })),
    );
    expect(body(apiCalls(http)[1])["maximumBytesBilled"]).toBe(String(150 * GIB));
    for (const bad of ["lots", String(2 * 1024 * GIB), "-1", "1.5"]) {
      const msg = await withEnv({ NIMBUS_MCP_GCP_MAX_BYTES_BILLED: bad }, () =>
        text(() => tools().call("gcp_cost_list", base)),
      );
      expect(msg).toContain("NIMBUS_MCP_GCP_MAX_BYTES_BILLED");
    }
    google((req) =>
      req.url.startsWith(TABLE_URL)
        ? tableMeta
        : {
            status: 400,
            body: JSON.stringify({
              error: {
                code: 400,
                message:
                  "Query exceeded limit for bytes billed: 10737418240. 21474836480 or higher required.",
                errors: [{ reason: "bytesBilledLimitExceeded" }],
              },
            }),
          },
    );
    const msg = await text(() => tools().call("gcp_cost_list", base));
    expect(msg).toContain("maxBytesBilled");
    expect(msg).toContain("nothing was billed");
  });

  test("Review Focus 3: an unfinished job is pending with a cursor; the cursor polls with GET and its location", async () => {
    google(
      answer(
        JSON.stringify({
          jobComplete: false,
          jobReference: { projectId: PROJECT, jobId: "job_9", location: "US" },
        }),
      ),
    );
    const first = JSON.parse(
      await text(() => tools().call("gcp_cost_list", { ...base, groupBy: ["service"] })),
    ) as {
      items: unknown[];
      pending: boolean;
      nextCursor: string;
    };
    expect(first.items).toEqual([]);
    expect(first.pending).toBe(true);
    const http = google((req) =>
      req.url.startsWith(`${QUERIES_URL}/job_9`) ? reply({ pageToken: "p2" }) : undefined,
    );
    const second = JSON.parse(
      await text(() =>
        tools().call("gcp_cost_list", { exportTable: TABLE, cursor: first.nextCursor }),
      ),
    ) as { items: unknown[]; nextCursor: string; pending?: boolean };
    expect(second.items).toHaveLength(1);
    expect(second.pending).toBeUndefined();
    const [poll] = apiCalls(http);
    expect(poll?.method).toBe("GET");
    const url = new URL(poll?.url ?? "");
    expect(url.pathname).toBe("/bigquery/v2/projects/my-project/queries/job_9");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      location: "US",
      maxResults: "1000",
      timeoutMs: "60000",
    });
    google((req) => (req.url.includes("/queries/job_1") ? reply() : undefined));
    await text(() =>
      tools().call("gcp_cost_list", { exportTable: TABLE, cursor: second.nextCursor }),
    );
  });

  test("a cursor for another project, a forged one, or an expired job is refused or explained", async () => {
    const forged = Buffer.from(
      JSON.stringify({
        project: "other-project",
        jobId: "j",
        location: "US",
        pageToken: null,
        groupBy: [],
      }),
    ).toString("base64url");
    const http = google((req) =>
      req.url.includes("/queries/") ? { status: 404, body: "{}" } : undefined,
    );
    expect(
      await text(() => tools().call("gcp_cost_list", { exportTable: TABLE, cursor: forged })),
    ).toContain("cursor");
    expect(
      await text(() => tools().call("gcp_cost_list", { exportTable: TABLE, cursor: "%%%" })),
    ).toContain("cursor");
    expect(apiCalls(http)).toHaveLength(0);
    const mine = Buffer.from(
      JSON.stringify({
        project: PROJECT,
        jobId: "j",
        location: "US",
        pageToken: null,
        groupBy: [],
      }),
    ).toString("base64url");
    expect(
      await text(() => tools().call("gcp_cost_list", { exportTable: TABLE, cursor: mine })),
    ).toContain("the query job has expired or was not found; run the query again");
  });

  test("a 403 or 404 on the table names the table and what to check", async () => {
    google((req) =>
      req.url.startsWith(TABLE_URL) ? { status: 403, body: '{"error":{"code":403}}' } : undefined,
    );
    let msg = await text(() => tools().call("gcp_cost_list", base));
    expect(msg).toContain(TABLE);
    expect(msg).toMatch(/access/i);
    google((req) =>
      req.url.startsWith(TABLE_URL) ? { status: 404, body: '{"error":{"code":404}}' } : undefined,
    );
    msg = await text(() => tools().call("gcp_cost_list", base));
    expect(msg).toContain(TABLE);
    expect(msg).toMatch(/not found/i);
  });

  test("the job runs in jobProjectId when given; a window over 366 days is refused", async () => {
    const http = google((req) =>
      req.url.startsWith(TABLE_URL)
        ? tableMeta
        : req.url.startsWith(`${BQ}/projects/billing-jobs/queries`)
          ? reply()
          : undefined,
    );
    await text(() => tools().call("gcp_cost_list", { ...base, jobProjectId: "billing-jobs" }));
    expect(apiCalls(http)[1]?.url).toBe(`${BQ}/projects/billing-jobs/queries`);
    expect(
      await text(() => tools().call("gcp_cost_list", { ...base, sinceMs: UNTIL - 400 * DAY_MS })),
    ).toContain("366");
  });

  test("every call carries the key-file token, not a gcloud one", async () => {
    const http = google(answer());
    await withEnv(keyEnv(), () => tools().call("gcp_cost_list", base));
    expect(apiCalls(http)[0]?.headers["authorization"]).toBe("Bearer tok");
  });
});
