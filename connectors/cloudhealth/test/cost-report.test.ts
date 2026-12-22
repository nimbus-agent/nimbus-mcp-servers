import { describe, expect, it } from "bun:test";
import { type CostReportOptions, costReport } from "../src/cost-report.ts";
import { member, report, TOTAL } from "./fixtures.ts";

const SERVICE = "AWS-Service-Category";
const EC2 = member("ec2_compute", "EC2 - Compute");
const S3 = member("s3_storage", "S3 - Storage");
const D1 = member("30", "2026-12-01");
const D2 = member("31", "2026-12-02");

const daily: CostReportOptions = {
  groupBy: [SERVICE],
  granularity: "daily",
  keep: () => true,
};

const byService = (data: unknown, days = [TOTAL, D1, D2]) =>
  report([{ time: days }, { [SERVICE]: [TOTAL, EC2, S3] }], data);

const row = (date: string, amount: number, value: string) => ({
  date,
  amount,
  currency: null,
  groups: [{ name: SERVICE, value }],
  attributes: { [SERVICE]: value === "S3 - Storage" ? "s3_storage" : "ec2_compute" },
});

describe("costReport", () => {
  it("reads each member's cells, and keeps the totals apart", () => {
    const data = [
      [[10], [7], [3]],
      [[6], [6], [0]],
      [[4], [1], [3]],
    ];
    expect(costReport(byService(data), daily)).toEqual({
      dates: ["2026-12-01", "2026-12-02"],
      groups: [
        [row("2026-12-01", 6, "EC2 - Compute"), row("2026-12-02", 1, "EC2 - Compute")],
        [row("2026-12-01", 0, "S3 - Storage"), row("2026-12-02", 3, "S3 - Storage")],
      ],
      reportTotal: 10,
      skipped: 0,
    });
  });

  it("reads null as no data at any depth, and a bare number as its cell", () => {
    const data = [null, [6, [null], null], null];
    expect(costReport(byService(data), daily)).toMatchObject({ groups: [], reportTotal: 6 });
    expect(costReport(byService([null, null, [4, 4, null]]), daily).groups).toEqual([
      [row("2026-12-02", 4, "EC2 - Compute")],
    ]);
    expect(costReport(byService(null), daily).groups).toEqual([]);
  });

  it("counts a cell it cannot read, and never as 0", () => {
    const read = costReport(byService([null, [null, ["7"], [3]], null]), daily);
    expect(read.skipped).toBe(1);
    expect(read.groups).toEqual([[row("2026-12-01", 3, "S3 - Storage")]]);
    expect(read.reportTotal).toBeNull();
  });

  it("leaves out the dates outside the window, from the total too", () => {
    const data = [null, [[6], ["x"], [6]], [[4], [4], null]];
    const read = costReport(byService(data), { ...daily, keep: (d) => d === "2026-12-02" });
    expect(read).toEqual({
      dates: ["2026-12-01", "2026-12-02"],
      groups: [[row("2026-12-02", 4, "EC2 - Compute")]],
      reportTotal: 4,
      skipped: 0,
    });
  });

  it("reads a report by time alone, whatever its time axis is called", () => {
    const months = [TOTAL, member("2026-11", "2026-11"), member("2026-12", "2026-12")];
    const reply = report([{ "Past-12-Months": months }], [[3], [1], [2]]);
    const read = costReport(reply, { groupBy: [], granularity: "monthly", keep: () => true });
    expect(read.groups).toEqual([
      [
        { date: "2026-11-01", amount: 1, currency: null, groups: [] },
        { date: "2026-12-01", amount: 2, currency: null, groups: [] },
      ],
    ]);
    expect(read.reportTotal).toBe(3);
  });

  it("keeps the order of two dimensions", () => {
    const reply = report(
      [{ time: [D1] }, { A: [member("a", "a1")] }, { B: [member("b", "b1"), member("c", "c1")] }],
      [[[[1], [2]]]],
    );
    const read = costReport(reply, { ...daily, groupBy: ["A", "B"] });
    expect(read.groups.map((g) => g[0]?.groups)).toEqual([
      [
        { name: "A", value: "a1" },
        { name: "B", value: "b1" },
      ],
      [
        { name: "A", value: "a1" },
        { name: "B", value: "c1" },
      ],
    ]);
  });

  it("reads no row from a total of either dimension", () => {
    const reply = report(
      [
        { time: [TOTAL, D1] },
        { A: [TOTAL, member("a", "a1"), member("b", "a2")] },
        { B: [TOTAL, member("c", "b1"), member("d", "b2")] },
      ],
      [
        null,
        [
          [[10], [4], [6]],
          [[3], [1], [2]],
          [[7], [3], [4]],
        ],
      ],
    );
    const read = costReport(reply, { ...daily, groupBy: ["A", "B"] });
    expect(read.groups.flat().map((r) => r.amount)).toEqual([1, 2, 3, 4]);
    expect(read.reportTotal).toBe(10);
  });

  it("gives no total when one date has none", () => {
    const data = [null, [[6], [6], null], [null, [4], null]];
    expect(costReport(byService(data), daily).reportTotal).toBeNull();
  });

  it("tells members with one label apart, and names one without a label", () => {
    const members = [member("1", "prod"), member("2", "prod"), member("3", "")];
    const reply = report([{ time: [D1] }, { "AWS-Account": members }], [[[1], [2], [3]]]);
    const read = costReport(reply, { ...daily, groupBy: ["AWS-Account"] });
    expect(read.groups.flat().map((r) => [r.groups[0]?.value, r.attributes])).toEqual([
      ["prod", { "AWS-Account": "1" }],
      ["prod", { "AWS-Account": "2" }],
      ["3", { "AWS-Account": "3" }],
    ]);
  });

  const good = [null, null, null];
  it.each<[string, unknown, string]>([
    ["another dimension", report([{ time: [D1] }, { Other: [EC2] }], [[[1]]]), "dimensions"],
    ["a missing dimension", report([{ time: [D1] }], [[1]]), "dimensions"],
    ["a short row", byService([null, [[1], [2]], null]), "does not line up"],
    ["a short cube", byService([null, null]), "does not line up"],
    ["two values in a cell", byService([null, [[1, 2], null, null], null]), "does not line up"],
    ["no data at all", byService(undefined), "does not line up"],
    ["a report that failed", { ...byService(good), status: "error" }, "could not run the report"],
    ["a month for a day", byService(good, [TOTAL, D1, member("1", "2026-12")]), "not a day"],
    [
      "a day that does not exist",
      byService(good, [TOTAL, D1, member("1", "2026-02-30")]),
      "not a day",
    ],
    [
      "a member without a name",
      report([{ time: [D1] }, { [SERVICE]: [{ label: "EC2" }] }], [[[1]]]),
      "without a name",
    ],
  ])("refuses %s", (_name, reply, message) => {
    expect(() => costReport(reply, daily)).toThrow(message);
  });
});
