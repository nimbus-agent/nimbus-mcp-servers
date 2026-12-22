import { describe, expect, it } from "bun:test";
import { metricArg } from "../src/client.ts";
import { costScope, dailyCostQuery, filtersArg, groupByArg } from "../src/query.ts";

describe("costScope", () => {
  it("covers everything with no filter", () => {
    expect(costScope("aws.cost.amortized", {}, [])).toBe("aws.cost.amortized{*}");
  });

  it("keeps, leaves out and groups", () => {
    expect(
      costScope("aws.cost.amortized", { service: ["ec2"], "!env": ["dev", "qa"] }, ["service"]),
    ).toBe('aws.cost.amortized{(service:"ec2") AND !env:"dev" AND !env:"qa"} by {service}');
  });

  it("offers a filter's values as alternatives", () => {
    expect(costScope("all.cost", { team: ["a b", "c"] }, ["team", "env"])).toBe(
      'all.cost{(team:"a b" OR team:"c")} by {team,env}',
    );
  });

  it("sums by day", () => {
    expect(dailyCostQuery("aws.cost.amortized", {}, ["service"])).toBe(
      "sum:aws.cost.amortized{*} by {service}.rollup(sum, daily)",
    );
  });
});

describe("what may reach a query", () => {
  const value = (v: string) => filtersArg.safeParse({ service: [v] }).success;

  it.each([['a" OR env:"b'], ["foo\\"], ["a*"], ["a\nb"], ["a\rb"], ["a\0b"], [""]])(
    "refuses the filter value %j",
    (v) => {
      expect(value(v)).toBe(false);
    },
  );

  it("keeps braces inside the quotes", () => {
    expect(value("x} by {y")).toBe(true);
    expect(costScope("m", { service: ["x} by {y"] }, [])).toBe('m{(service:"x} by {y")}');
  });

  it.each([["!!env"], ["env:prod"], ["service} by {x"], ["a b"], [""]])(
    "refuses the filter key %j",
    (key) => {
      expect(filtersArg.safeParse({ [key]: ["v"] }).success).toBe(false);
    },
  );

  it.each([["service} by {x"], ["!env"], ["env,team"]])("refuses to group by %j", (key) => {
    expect(groupByArg(4).safeParse([key]).success).toBe(false);
  });

  it("refuses the same group key twice, and more keys than allowed", () => {
    expect(groupByArg(4).safeParse(["env", "env"]).success).toBe(false);
    expect(groupByArg(2).safeParse(["a", "b", "c"]).success).toBe(false);
    expect(groupByArg(2).safeParse(["a", "b"]).success).toBe(true);
  });

  it.each([["aws.cost{*}"], ["sum:aws.cost"], ["a b"], ["a-b"], [".a"]])(
    "refuses the metric %j",
    (metric) => {
      expect(metricArg.safeParse(metric).success).toBe(false);
    },
  );
});
