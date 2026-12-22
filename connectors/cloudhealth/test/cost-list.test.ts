import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { type FetchStub, stubFetch } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { configured, member, REST, report, TOTAL, toolsAt } from "./fixtures.ts";

const SERVICE = "AWS-Service-Category";
const at = (day: string) => Date.parse(`${day}T00:00:00Z`);

const DAYS = ["2026-12-19", "2026-12-20", "2026-12-21"].map((d, i) => member(String(i), d));
const DAILY = report(
  [{ time: [TOTAL, ...DAYS] }, { [SERVICE]: [TOTAL, member("ec2", "EC2"), member("s3", "S3")] }],
  [null, [[101], [1], [100]], [[12], [2], [10]], [[23], [3], [20]]],
);

const MONTHS = ["2026-10", "2026-11", "2026-12"].map((m) => member(m, m));
const MONTHLY = report([{ time: [TOTAL, ...MONTHS] }], [[6], [1], [2], [3]]);

interface CostAnswer {
  items: { date: string; amount: number }[];
}

let http: FetchStub | undefined;

function list(args: Record<string, unknown>, reply: unknown = DAILY): Promise<unknown> {
  http?.restore();
  http = stubFetch(JSON.stringify(reply));
  return configured(() => toolsAt().callJson("cloudhealth_cost_list", args));
}

const dates = (answer: unknown) => (answer as CostAnswer).items.map((r) => r.date);

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("cloudhealth_cost_list", () => {
  it("asks for the cost history by day, its dimensions and its filters", async () => {
    await list({
      groupBy: [SERVICE],
      filters: { [SERVICE]: ["ec2", "s3"], "!AWS-Account": ["7"] },
    });
    const url = new URL(http?.only.url ?? "");
    expect(url.origin + url.pathname).toBe(`${REST}/olap_reports/cost/history`);
    expect([...url.searchParams]).toEqual([
      ["interval", "daily"],
      ["dimensions[]", "time"],
      ["dimensions[]", SERVICE],
      ["measures[]", "cost"],
      ["filters[]", `${SERVICE}:select:ec2,s3`],
      ["filters[]", "AWS-Account:reject:7"],
      ["collapse_null_arrays", "1"],
    ]);
  });

  it("answers the whole report without a window, and says what it covers", async () => {
    expect(await list({ groupBy: [SERVICE], groupLimit: 1 })).toEqual({
      items: [100, 10, 20].map((amount, i) => ({
        date: `2026-12-${String(19 + i)}`,
        amount,
        currency: null,
        groups: [{ name: SERVICE, value: "S3" }],
        attributes: { [SERVICE]: "s3" },
      })),
      nextCursor: null,
      skipped: 0,
      groupsLeftOut: 1,
      amountLeftOut: 6,
      reportTotal: 136,
      coveredFrom: "2026-12-19",
      coveredTo: "2026-12-21",
    });
  });

  it("keeps the days of the window, and ranks the groups by them only", async () => {
    const answer = await list({
      groupBy: [SERVICE],
      sinceMs: at("2026-12-20") + 5000,
      untilMs: at("2026-12-21"),
    });
    expect(answer).toMatchObject({ reportTotal: 12, coveredFrom: "2026-12-19" });
    expect(dates(answer)).toEqual(["2026-12-20", "2026-12-20"]);
  });

  it("keeps every month the window touches", async () => {
    const args = { granularity: "monthly" };
    expect(dates(await list(args, MONTHLY))).toEqual(["2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(
      dates(await list({ ...args, sinceMs: at("2026-11-15"), untilMs: at("2026-11-20") }, MONTHLY)),
    ).toEqual(["2026-11-01"]);
    expect(
      dates(await list({ ...args, sinceMs: at("2026-11-15"), untilMs: at("2026-12-01") }, MONTHLY)),
    ).toEqual(["2026-11-01"]);
  });

  it("refuses a window the report does not cover, rather than answering nothing", async () => {
    await expect(
      list({ groupBy: [SERVICE], sinceMs: at("2026-10-01"), untilMs: at("2026-10-05") }),
    ).rejects.toThrow(
      "CloudHealth's daily report covers 2026-12-19 to 2026-12-21; use granularity monthly for older cost",
    );
    await expect(list({ groupBy: [SERVICE], sinceMs: at("2026-12-22") })).rejects.toThrow(
      "covers 2026-12-19 to 2026-12-21",
    );
    await expect(
      list({ granularity: "monthly", untilMs: at("2026-10-01") }, MONTHLY),
    ).rejects.toThrow("CloudHealth's monthly report covers 2026-10 to 2026-12");
  });

  it.each<[string, Record<string, unknown>]>([
    ["a reversed window", { sinceMs: at("2026-12-21"), untilMs: at("2026-12-20") }],
    ["time as a group", { groupBy: ["time"] }],
    ["time as a filter", { filters: { time: ["-1"] } }],
    ["the same group twice", { groupBy: [SERVICE, SERVICE] }],
    ["a member that ends the filter", { filters: { [SERVICE]: ["ec2,s3"] } }],
    ["a member that adds an operator", { filters: { [SERVICE]: ["ec2:reject"] } }],
    ["a dimension that adds a parameter", { groupBy: ["a&b"] }],
  ])("refuses %s before any request", async (_name, args) => {
    await expect(list(args)).rejects.toThrow();
    expect(http?.calls).toHaveLength(0);
  });
});

describe("cloudhealth_cost_dimension_list", () => {
  const NEW = {
    dimensions: [
      { label: "Days", name: "time", members: [{ label: "2026-12-01", name: "1" }] },
      {
        label: "Function Perspective",
        name: "Groupset-999",
        members: [TOTAL, member("27715", "Zookeeper"), { label: "no name" }],
      },
      { label: "nameless" },
    ],
    measures: [],
  };

  function dimensions(args: Record<string, unknown>): Promise<unknown> {
    http?.restore();
    http = stubFetch(JSON.stringify(NEW));
    return configured(() => toolsAt().callJson("cloudhealth_cost_dimension_list", args));
  }

  it("lists what cost can be grouped by", async () => {
    expect(await dimensions({})).toEqual({
      items: [{ name: "Groupset-999", label: "Function Perspective", memberCount: 1 }],
      skipped: 1,
    });
    expect(http?.only.url).toBe(`${REST}/olap_reports/cost/history/new`);
  });

  it("lists one dimension's members, and names an unknown one", async () => {
    expect(await dimensions({ dimension: "Groupset-999" })).toEqual({
      name: "Groupset-999",
      label: "Function Perspective",
      members: [{ name: "27715", label: "Zookeeper" }],
      membersLeftOut: 0,
    });
    await expect(dimensions({ dimension: "Nope" })).rejects.toThrow(
      "no CloudHealth cost dimension Nope",
    );
  });
});
