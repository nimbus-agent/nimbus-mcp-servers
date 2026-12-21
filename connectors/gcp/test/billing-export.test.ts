import { describe, expect, test } from "bun:test";
import {
  decodeCursor,
  type ExportCursor,
  encodeCursor,
  exportRows,
  exportSql,
  partitionOf,
} from "../src/billing-export.ts";

const TABLE = "my-project.billing.gcp_billing_export_v1_01A2B3_C4D5E6_F7A8B9";
const NONE = { kind: "none" } as const;

/** The SQL with runs of whitespace folded, so assertions do not depend on layout. */
const flat = (sql: string) => sql.replace(/\s+/g, " ").trim();

describe("exportSql", () => {
  test("net daily spend by service: credits added with IFNULL, NUMERIC sums, the window as parameters", () => {
    const { sql, params } = exportSql(TABLE, NONE, ["service"], "Daily", "net");
    const s = flat(sql);
    expect(s).toContain(`FROM \`${TABLE}\``);
    expect(s).toContain("DATE(usage_start_time) AS usage_day");
    expect(s).toContain("currency AS currency_code");
    expect(s).toContain("service.description AS g0");
    expect(s).toContain(
      "SUM(CAST(cost AS NUMERIC) + IFNULL((SELECT SUM(CAST(c.amount AS NUMERIC)) FROM UNNEST(IFNULL(credits, [])) c), NUMERIC '0')) AS amount_sum",
    );
    expect(s).toContain(
      "WHERE usage_start_time >= TIMESTAMP(@start) AND usage_start_time < TIMESTAMP(@end)",
    );
    expect(s).toContain("GROUP BY usage_day, currency_code, g0");
    expect(params).toEqual([]);
  });

  test("gross, monthly, by two groups, one a label read as a parameter", () => {
    const { sql, params } = exportSql(TABLE, NONE, ["project", "label:team"], "Monthly", "gross");
    const s = flat(sql);
    expect(s).toContain("DATE_TRUNC(DATE(usage_start_time), MONTH) AS usage_day");
    expect(s).toContain("SUM(CAST(cost AS NUMERIC)) AS amount_sum");
    expect(s).not.toContain("credits");
    expect(s).toContain("project.id AS g0");
    expect(s).toContain(
      "(SELECT l.value FROM UNNEST(IFNULL(labels, [])) l WHERE l.key = @label1 LIMIT 1) AS g1",
    );
    expect(s).not.toContain("team");
    expect(params).toEqual([
      { name: "label1", parameterType: { type: "STRING" }, parameterValue: { value: "team" } },
    ]);
  });

  test("each other group names its column; the partition clause is a lower bound a day early", () => {
    expect(flat(exportSql(TABLE, NONE, ["sku", "region"], "Daily", "net").sql)).toContain(
      "sku.description AS g0, location.region AS g1",
    );
    expect(flat(exportSql(TABLE, NONE, ["cost_type"], "Daily", "net").sql)).toContain(
      "cost_type AS g0",
    );
    expect(flat(exportSql(TABLE, { kind: "ingestion" }, [], "Daily", "net").sql)).toContain(
      "WHERE _PARTITIONTIME >= TIMESTAMP_SUB(TIMESTAMP(@start), INTERVAL 1 DAY) AND usage_start_time",
    );
    expect(
      flat(
        exportSql(TABLE, { kind: "column", name: "export_day", type: "DATE" }, [], "Daily", "net")
          .sql,
      ),
    ).toContain("WHERE `export_day` >= DATE_SUB(CAST(@start AS DATE), INTERVAL 1 DAY) AND");
    expect(
      flat(
        exportSql(
          TABLE,
          { kind: "column", name: "usage_start_time", type: "TIMESTAMP" },
          [],
          "Daily",
          "net",
        ).sql,
      ),
    ).toContain("WHERE `usage_start_time` >= TIMESTAMP_SUB(TIMESTAMP(@start), INTERVAL 1 DAY) AND");
    expect(flat(exportSql(TABLE, NONE, [], "Daily", "net").sql)).toContain(
      "GROUP BY usage_day, currency_code ",
    );
  });
});

describe("partitionOf", () => {
  test("reads the three schemes from tables.get", () => {
    expect(partitionOf({ timePartitioning: { type: "DAY" } })).toEqual({ kind: "ingestion" });
    expect(
      partitionOf({
        timePartitioning: { type: "DAY", field: "usage_start_time" },
        schema: { fields: [{ name: "usage_start_time", type: "TIMESTAMP" }] },
      }),
    ).toEqual({ kind: "column", name: "usage_start_time", type: "TIMESTAMP" });
    expect(partitionOf({})).toEqual({ kind: "none" });
    expect(partitionOf({ timePartitioning: { field: "x`y" } })).toEqual({ kind: "none" });
    expect(
      partitionOf({
        timePartitioning: { field: "n" },
        schema: { fields: [{ name: "n", type: "INTEGER" }] },
      }),
    ).toEqual({ kind: "none" });
  });
});

describe("exportRows", () => {
  const schema = {
    fields: [
      { name: "usage_day" },
      { name: "currency_code" },
      { name: "g0" },
      { name: "g1" },
      { name: "amount_sum" },
    ],
  };

  test("maps cells by field name; a null group is null; a bad amount or day is skipped and counted", () => {
    const page = exportRows(
      {
        jobComplete: true,
        schema,
        rows: [
          {
            f: [
              { v: "2026-11-01" },
              { v: "USD" },
              { v: "Compute Engine" },
              { v: "prod" },
              { v: "12.500000000" },
            ],
          },
          { f: [{ v: "2026-11-01" }, { v: null }, { v: null }, { v: null }, { v: "-0.25" }] },
          { f: [{ v: "2026-11-02" }, { v: "USD" }, { v: "x" }, { v: "y" }, { v: "NaN" }] },
          { f: [{ v: "11/03/2026" }, { v: "USD" }, { v: "x" }, { v: "y" }, { v: "1" }] },
        ],
      },
      ["service", "label:env"],
    );
    expect(page).toEqual({
      items: [
        {
          date: "2026-11-01",
          amount: 12.5,
          currency: "USD",
          groups: [
            { name: "service", value: "Compute Engine" },
            { name: "tag:env", value: "prod" },
          ],
        },
        {
          date: "2026-11-01",
          amount: -0.25,
          currency: null,
          groups: [
            { name: "service", value: null },
            { name: "tag:env", value: null },
          ],
        },
      ],
      nextCursor: null,
      skipped: 2,
    });
  });

  test("a complete reply with no rows is an empty page; a reply missing a column is an error", () => {
    expect(exportRows({ jobComplete: true, schema, totalRows: "0" }, [])).toEqual({
      items: [],
      nextCursor: null,
      skipped: 0,
    });
    expect(() =>
      exportRows({ jobComplete: true, schema: { fields: [{ name: "usage_day" }] }, rows: [] }, []),
    ).toThrow("no currency_code column");
  });
});

describe("the cursor", () => {
  const c: ExportCursor = {
    project: "my-project",
    jobId: "job_1",
    location: "US",
    pageToken: "pt/2+=",
    groupBy: ["service", "label:env"],
  };

  test("round-trips, and every field is checked again on the way back", () => {
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor(encodeCursor({ ...c, location: null, pageToken: null }))).toMatchObject({
      location: null,
      pageToken: null,
    });
    const forged = (o: Record<string, unknown>) =>
      Buffer.from(JSON.stringify(o)).toString("base64url");
    for (const bad of [
      forged({ ...c, project: "../x" }),
      forged({ ...c, jobId: "a/b" }),
      forged({ ...c, location: "us central" }),
      forged({ ...c, groupBy: ["label:Bad"] }),
      forged({ ...c, groupBy: ["service", "sku", "project"] }),
      "not-a-cursor",
    ]) {
      expect(() => decodeCursor(bad)).toThrow("cursor");
    }
  });
});

describe("final review fixes", () => {
  test("I3: a DATE partition column is compared with the start cast to DATE, not DATE(STRING)", () => {
    const s = flat(
      exportSql(TABLE, { kind: "column", name: "export_day", type: "DATE" }, [], "Daily", "net")
        .sql,
    );
    expect(s).toContain("WHERE `export_day` >= DATE_SUB(CAST(@start AS DATE), INTERVAL 1 DAY) AND");
    expect(s).not.toContain("DATE(@start)");
  });
});
