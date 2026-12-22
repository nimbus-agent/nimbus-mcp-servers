import { describe, expect, it } from "bun:test";
import { cloudzeroRecommendation } from "../src/recommendation.ts";
import { METADATA_SECRET, REASON_SECRET, RECOMMENDATION } from "./fixtures.ts";

describe("cloudzeroRecommendation", () => {
  it("maps a recommendation to the cost kit's shape plus CloudZero's effort and impact", () => {
    expect(cloudzeroRecommendation(RECOMMENDATION)).toEqual({
      id: "rec-12345",
      provider: "AWS",
      accountId: "123456789012",
      service: "AmazonEC2",
      resource: "web-1",
      description: "Rightsize EC2 instance",
      type: "CIR-AWS-00216",
      category: "optimization",
      saving: { amount: 150, period: "month", currency: null },
      resourcesAffected: null,
      createdAt: "1766000000",
      documentationUrl: null,
      status: "not_started",
      effort: "low",
      workItem: null,
      costImpactLast30Days: 150,
      realizedSavingsLast30Days: 0,
    });
  });

  it("never carries metadata, the last update's reason, actions or graph filters", () => {
    const text = JSON.stringify(cloudzeroRecommendation(RECOMMENDATION));
    expect(text).not.toContain(METADATA_SECRET);
    expect(text).not.toContain(REASON_SECRET);
    expect(text).not.toContain("resize");
  });

  it("falls back to the resource id, and reads missing lists and impact as null", () => {
    const {
      resource_name: _n,
      account: _a,
      cloud_provider: _p,
      service: _s,
      ...bare
    } = RECOMMENDATION;
    expect(cloudzeroRecommendation({ ...bare, cost_impact_last_30_days: "x" })).toMatchObject({
      resource: RECOMMENDATION.resource,
      provider: null,
      accountId: null,
      service: null,
      saving: { amount: null },
    });
  });

  it("is null without a recommendation_id", () => {
    const { recommendation_id: _id, ...bare } = RECOMMENDATION;
    expect(cloudzeroRecommendation(bare)).toBeNull();
  });
});
