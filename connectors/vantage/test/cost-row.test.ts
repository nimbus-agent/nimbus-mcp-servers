import { describe, expect, it } from "bun:test";
import { effectiveGroupBy, VANTAGE_DEFAULT_GROUP_BY, vantageCostRow } from "../src/cost-row.ts";

const DOC_ROW = {
  accrued_at: "2023-06-05",
  amount: "100.0",
  currency: "USD",
  provider: "aws",
  account_id: "mock_56789",
  service: "AmazonSNS",
};

function names(row: ReturnType<typeof vantageCostRow>): (string | undefined)[] {
  return row?.groups.map((g) => g.name) ?? [];
}

function groupValue(
  row: ReturnType<typeof vantageCostRow>,
  name: string,
): string | null | undefined {
  return row?.groups.find((g) => g.name === name)?.value;
}

describe("vantageCostRow", () => {
  it("reads the documented row", () => {
    expect(vantageCostRow(DOC_ROW, VANTAGE_DEFAULT_GROUP_BY)).toEqual({
      date: "2023-06-05",
      amount: 100,
      currency: "USD",
      groups: [
        { name: "provider", value: "aws" },
        { name: "service", value: "AmazonSNS" },
        { name: "account_id", value: "mock_56789" },
      ],
    });
  });

  it("orders a saved report's fields by code unit", () => {
    expect(names(vantageCostRow(DOC_ROW, []))).toEqual(["account_id", "provider", "service"]);
  });

  it("keeps a saved report's raw tag as a group named tag", () => {
    const row = vantageCostRow({ ...DOC_ROW, tag: "team-a" }, []);
    expect(names(row)).toEqual(["account_id", "provider", "service", "tag"]);
    expect(groupValue(row, "tag")).toBe("team-a");
  });

  it("reads requested tags from the tags array by position", () => {
    const row = vantageCostRow({ ...DOC_ROW, tags: ["owner:acme", "repo:web"], tag: "acme" }, [
      "provider",
      "tag:owner",
      "tag:repo",
    ]);
    expect(names(row)).toEqual(["provider", "tag:owner", "tag:repo", "account_id", "service"]);
    expect(groupValue(row, "tag:owner")).toBe("acme");
    expect(groupValue(row, "tag:repo")).toBe("web");
  });

  it("matches the longest requested key when tags are out of order", () => {
    const row = vantageCostRow(
      { ...DOC_ROW, tags: ["aws:cloudformation:stack-name:s1", "aws:x"] },
      ["tag:aws", "tag:aws:cloudformation:stack-name"],
    );
    expect(groupValue(row, "tag:aws")).toBe("x");
    expect(groupValue(row, "tag:aws:cloudformation:stack-name")).toBe("s1");
  });

  it("marks a missing tag null", () => {
    const empty = vantageCostRow({ ...DOC_ROW, tags: ["owner:"] }, ["tag:owner"]);
    expect(groupValue(empty, "tag:owner")).toBeNull();
    const single = vantageCostRow({ ...DOC_ROW, tag: "acme" }, ["tag:owner", "tag:repo"]);
    expect(groupValue(single, "tag:owner")).toBe("acme");
    expect(groupValue(single, "tag:repo")).toBeNull();
    expect(names(single)).not.toContain("tag");
  });

  it("treats a tag: field ending in _cost as a dimension", () => {
    const row = vantageCostRow({ ...DOC_ROW, "tag:team_cost": "x" }, []);
    expect(groupValue(row, "tag:team_cost")).toBe("x");
    expect(row?.breakdown).toBeUndefined();
  });

  it("puts numeric _cost and _amount siblings in breakdown", () => {
    const row = vantageCostRow(
      { ...DOC_ROW, total_cost: "5.5", usage_amount: 2, odd_cost: "n/a" },
      VANTAGE_DEFAULT_GROUP_BY,
    );
    expect(row?.breakdown).toEqual({ total_cost: 5.5, usage_amount: 2 });
    expect(names(row)).not.toContain("odd_cost");
  });

  it("passes a 300-char value whole", () => {
    const long = "s".repeat(300);
    expect(groupValue(vantageCostRow({ ...DOC_ROW, service: long }, []), "service")).toBe(long);
  });

  it("passes a value with / and % unescaped", () => {
    expect(groupValue(vantageCostRow({ ...DOC_ROW, service: "a/b%c" }, []), "service")).toBe(
      "a/b%c",
    );
  });

  it("keeps a currency that is not three letters as null", () => {
    expect(vantageCostRow({ ...DOC_ROW, currency: "US$" }, [])?.currency).toBeNull();
  });

  it("returns a row with no groups when it carries no dimension", () => {
    expect(
      vantageCostRow({ accrued_at: "2023-06-05", amount: 3, currency: "USD" }, [])?.groups,
    ).toEqual([]);
  });

  it("drops a row with no usable day or amount", () => {
    expect(vantageCostRow({ ...DOC_ROW, amount: "0x10" }, [])).toBeNull();
    expect(vantageCostRow({ ...DOC_ROW, accrued_at: "nope" }, [])).toBeNull();
    expect(vantageCostRow("x", [])).toBeNull();
  });
});

describe("effectiveGroupBy", () => {
  it("prefers VANTAGE_GROUP_BY, trimmed and without empties", () => {
    expect(effectiveGroupBy(" a, ,b ", "")).toEqual(["a", "b"]);
  });

  it("falls back to the default without a saved report", () => {
    expect(effectiveGroupBy("", "")).toEqual(["provider", "service", "account_id"]);
  });

  it("is empty for a saved report", () => {
    expect(effectiveGroupBy("", "rprt_1")).toEqual([]);
  });
});
