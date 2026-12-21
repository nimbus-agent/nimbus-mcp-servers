// Documentation-shaped Cost Explorer replies (the GetCostAndUsage example and its field reference,
// https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_GetCostAndUsage.html),
// never a live recording.
import { describe, expect, it } from "bun:test";
import { ceCostRows, ceGroupName } from "../src/cost-explorer.ts";

const SERVICE_AND_TEAM = [
  { type: "DIMENSION", key: "SERVICE" },
  { type: "TAG", key: "team" },
] as const;

function period(start: string, groups: unknown[], extra: Record<string, unknown> = {}) {
  return {
    TimePeriod: { Start: start, End: "2026-12-02" },
    Total: {},
    Groups: groups,
    Estimated: false,
    ...extra,
  };
}

function group(keys: string[], amount: unknown, unit: unknown = "USD") {
  return { Keys: keys, Metrics: { UnblendedCost: { Amount: amount, Unit: unit } } };
}

describe("ceGroupName", () => {
  it("names a dimension by its key, a tag as tag:<key>, a cost category as cost_category:<key>", () => {
    expect(ceGroupName({ type: "DIMENSION", key: "SERVICE" })).toBe("SERVICE");
    expect(ceGroupName({ type: "TAG", key: "team" })).toBe("tag:team");
    expect(ceGroupName({ type: "COST_CATEGORY", key: "Env" })).toBe("cost_category:Env");
  });
});

describe("ceCostRows", () => {
  it("makes one row per period and group, in the grouping order", () => {
    const page = ceCostRows(
      {
        ResultsByTime: [period("2026-12-01", [group(["Amazon EC2", "team$web"], "12.5")])],
        NextPageToken: "tok",
      },
      "UnblendedCost",
      SERVICE_AND_TEAM,
    );
    expect(page).toEqual({
      items: [
        {
          date: "2026-12-01",
          amount: 12.5,
          currency: "USD",
          groups: [
            { name: "SERVICE", value: "Amazon EC2" },
            { name: "tag:team", value: "web" },
          ],
          attributes: { end: "2026-12-02", estimated: "false" },
        },
      ],
      nextCursor: "tok",
      skipped: 0,
    });
  });

  it("reads the period total when there is no group-by", () => {
    const page = ceCostRows(
      {
        ResultsByTime: [
          {
            TimePeriod: { Start: "2026-12-01", End: "2026-12-02" },
            Total: { UnblendedCost: { Amount: "3", Unit: "USD" } },
            Groups: [],
            Estimated: true,
          },
        ],
      },
      "UnblendedCost",
      [],
    );
    expect(page.items).toEqual([
      {
        date: "2026-12-01",
        amount: 3,
        currency: "USD",
        groups: [],
        attributes: { end: "2026-12-02", estimated: "true" },
      },
    ]);
    expect(page.nextCursor).toBeNull();
  });

  it.each([
    ["an empty amount", ""],
    ["NaN", "NaN"],
    ["a missing amount", undefined],
  ])("skips and counts a row with %s, never 0", (_name, amount) => {
    const page = ceCostRows(
      { ResultsByTime: [period("2026-12-01", [group(["EC2", "team$a"], amount)])] },
      "UnblendedCost",
      SERVICE_AND_TEAM,
    );
    expect(page.items).toEqual([]);
    expect(page.skipped).toBe(1);
  });

  it("an empty tag value is untagged; a value holding $ keeps all after the first $", () => {
    const page = ceCostRows(
      {
        ResultsByTime: [
          period("2026-12-01", [group(["EC2", "team$"], "1"), group(["EC2", "team$a$b"], "2")]),
        ],
      },
      "UnblendedCost",
      SERVICE_AND_TEAM,
    );
    expect(page.items.map((r) => r.groups[1])).toEqual([
      { name: "tag:team", value: null },
      { name: "tag:team", value: "a$b" },
    ]);
  });

  it("a usage metric's unit is never a currency: kept in attributes.unit", () => {
    const usage = (unit: string) => ({
      Keys: ["EC2", "team$a"],
      Metrics: { UsageQuantity: { Amount: "7", Unit: unit } },
    });
    const page = ceCostRows(
      { ResultsByTime: [period("2026-12-01", [usage("N/A"), usage("Hrs")])] },
      "UsageQuantity",
      SERVICE_AND_TEAM,
    );
    expect(page.items.map((r) => [r.currency, r.attributes?.["unit"]])).toEqual([
      [null, "N/A"],
      [null, "Hrs"],
    ]);
  });

  it("skips and counts a period whose start does not parse, and a group without keys", () => {
    const page = ceCostRows(
      {
        ResultsByTime: [
          period("not a date", [group(["EC2", "team$a"], "1")]),
          period("2026-12-01", [{ Metrics: { UnblendedCost: { Amount: "1", Unit: "USD" } } }]),
        ],
      },
      "UnblendedCost",
      SERVICE_AND_TEAM,
    );
    expect(page.items).toEqual([]);
    expect(page.skipped).toBe(2);
  });

  it("a reply without ResultsByTime is refused, not read as no spend", () => {
    expect(() => ceCostRows({}, "UnblendedCost", [])).toThrow(
      "unexpected reply from aws ce get-cost-and-usage",
    );
  });
});
