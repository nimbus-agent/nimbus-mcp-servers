import { describe, expect, it } from "bun:test";
import { cloudzeroInsight } from "../src/insight.ts";
import { INSIGHT } from "./fixtures.ts";

describe("cloudzeroInsight", () => {
  it("maps an insight", () => {
    expect(cloudzeroInsight(INSIGHT)).toEqual({
      id: "i_1",
      title: "Idle RDS instance",
      status: "new",
      effort: "low",
      category: "Cost Anomaly",
      costImpact: 120.5,
      description: "An RDS instance has had no connections for 14 days.",
      link: "https://app.cloudzero.com/insights/i_1",
      created: "1766000000",
      lastUpdated: "1766400000",
    });
  });

  it("keeps only an http or https link", () => {
    for (const link of ["javascript:alert(1)", "file:///etc/passwd", "not a url", 7]) {
      expect(cloudzeroInsight({ ...INSIGHT, link })?.link).toBeNull();
    }
    expect(cloudzeroInsight({ ...INSIGHT, link: "http://x.example/a" })?.link).toBe(
      "http://x.example/a",
    );
  });

  it("cuts a long description at 2000 characters and reads a bad cost impact as null", () => {
    const insight = cloudzeroInsight({
      ...INSIGHT,
      description: "d".repeat(5000),
      cost_impact: "?",
    });
    expect(insight?.description).toHaveLength(2000);
    expect(insight?.costImpact).toBeNull();
  });

  it("is null without an id", () => {
    expect(cloudzeroInsight({ ...INSIGHT, id: null })).toBeNull();
  });
});
