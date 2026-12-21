import { describe, expect, test } from "bun:test";
import { queryBody, queryRows } from "../src/cost-query.ts";

const col = (name: string, type = "String") => ({ name, type });

describe("queryRows", () => {
  test("maps columns by name, in any order, with dimension and tag groups", () => {
    const reply = {
      properties: {
        columns: [
          col("Currency"),
          col("ServiceName"),
          col("UsageDate", "Number"),
          col("Cost", "Number"),
          col("team"),
        ],
        rows: [
          ["USD", "Storage", 20261103, 4.5, "web"],
          ["USD", "Compute", 20261103, 2, ""],
        ],
        nextLink: "https://management.azure.com/x?api-version=1&$skiptoken=page2",
      },
    };
    const page = queryRows(reply, [
      { type: "Dimension", name: "ServiceName" },
      { type: "TagKey", name: "team" },
    ]);
    expect(page).toEqual({
      items: [
        {
          date: "2026-11-03",
          amount: 4.5,
          currency: "USD",
          groups: [
            { name: "ServiceName", value: "Storage" },
            { name: "tag:team", value: "web" },
          ],
        },
        {
          date: "2026-11-03",
          amount: 2,
          currency: "USD",
          groups: [
            { name: "ServiceName", value: "Compute" },
            { name: "tag:team", value: null },
          ],
        },
      ],
      nextCursor: "page2",
      skipped: 0,
    });
  });

  test("a tag grouping may come back as a Tag column holding key:value", () => {
    const reply = {
      properties: {
        columns: [col("Cost", "Number"), col("UsageDate", "Number"), col("Tag"), col("Currency")],
        rows: [
          [1, 20261101, "team:a:b", "EUR"],
          [2, 20261101, "", "EUR"],
        ],
      },
    };
    const page = queryRows(reply, [{ type: "TagKey", name: "team" }]);
    expect(page.items.map((r) => r.groups)).toEqual([
      [{ name: "tag:team", value: "a:b" }],
      [{ name: "tag:team", value: null }],
    ]);
  });

  test("a monthly date is the month's first day, never shifted by the local zone", () => {
    const reply = {
      properties: {
        columns: [col("Cost", "Number"), col("BillingMonth", "Datetime"), col("Currency")],
        rows: [[3, "2026-11-01T00:00:00", "USD"]],
      },
    };
    expect(queryRows(reply, []).items[0]?.date).toBe("2026-11-01");
  });

  test("a row whose cost is not a number is skipped and counted, never 0", () => {
    const reply = {
      properties: {
        columns: [col("Cost", "Number"), col("UsageDate", "Number"), col("Currency")],
        rows: [
          ["", 20261101, "USD"],
          [null, 20261101, "USD"],
          ["NaN", 20261101, "USD"],
          [1, "bad", "USD"],
          "not a row",
          [5, 20261101, "USD"],
        ],
      },
    };
    const page = queryRows(reply, []);
    expect(page.items.map((r) => r.amount)).toEqual([5]);
    expect(page.skipped).toBe(5);
  });

  test("no Currency column gives currency null, never an assumed USD", () => {
    const reply = {
      properties: {
        columns: [col("PreTaxCost", "Number"), col("UsageDate", "Number")],
        rows: [[1, 20261101]],
      },
    };
    expect(queryRows(reply, []).items[0]?.currency).toBeNull();
  });

  test("a 204 (no body) is an empty page; a reply with no cost or date column is an error", () => {
    expect(queryRows(null, [])).toEqual({ items: [], nextCursor: null, skipped: 0 });
    expect(() => queryRows({ properties: { columns: [col("UsageDate")], rows: [] } }, [])).toThrow(
      /Cost/,
    );
    expect(() => queryRows({ properties: { columns: [col("Cost")], rows: [] } }, [])).toThrow(
      /date/,
    );
  });
});

describe("queryBody", () => {
  test("asks for one custom window, an inclusive end, the cost summed and the groups given", () => {
    expect(
      queryBody({
        type: "AmortizedCost",
        granularity: "Monthly",
        from: "2026-10-01",
        to: "2026-11-30",
        groupBy: [{ type: "TagKey", name: "team" }],
      }),
    ).toEqual({
      type: "AmortizedCost",
      timeframe: "Custom",
      timePeriod: { from: "2026-10-01T00:00:00Z", to: "2026-11-30T23:59:59Z" },
      dataset: {
        granularity: "Monthly",
        aggregation: { Cost: { name: "Cost", function: "Sum" } },
        grouping: [{ type: "TagKey", name: "team" }],
      },
    });
  });
});
