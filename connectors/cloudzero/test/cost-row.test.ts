import { describe, expect, it } from "bun:test";
import { cloudzeroCostRow } from "../src/cost-row.ts";

describe("cloudzeroCostRow", () => {
  it("maps a row to the cost kit's day, amount and groups, in groupBy order", () => {
    expect(
      cloudzeroCostRow(
        {
          usage_date: "2026-12-01T00:00:00+00:00",
          cost: 1234.56,
          Region: "us-east-1",
          "Tag:Name": "web",
        },
        ["Tag:Name", "Region"],
      ),
    ).toEqual({
      date: "2026-12-01",
      amount: 1234.56,
      currency: null,
      groups: [
        { name: "tag:Name", value: "web" },
        { name: "Region", value: "us-east-1" },
      ],
    });
  });

  it("reads a group the row does not carry as null", () => {
    expect(
      cloudzeroCostRow({ usage_date: "2026-12-01T00:00:00Z", cost: 1 }, ["Account"])?.groups,
    ).toEqual([{ name: "Account", value: null }]);
  });

  it("reads a numeric string amount, and keeps the projected row count as usage", () => {
    expect(
      cloudzeroCostRow(
        { usage_date: "2026-12-01T00:00:00Z", cost: "12.5", projected_row_count: 482 },
        [],
      ),
    ).toEqual({
      date: "2026-12-01",
      amount: 12.5,
      currency: null,
      groups: [],
      usage: { projectedRowCount: 482 },
    });
  });

  it("is null when the amount or the day cannot be read, never a zero", () => {
    for (const cost of ["abc", null, undefined, "", Number.NaN]) {
      expect(cloudzeroCostRow({ usage_date: "2026-12-01T00:00:00Z", cost }, [])).toBeNull();
    }
    expect(cloudzeroCostRow({ usage_date: "not a day", cost: 1 }, [])).toBeNull();
    expect(cloudzeroCostRow("nope", [])).toBeNull();
  });
});
