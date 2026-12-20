import { describe, expect, it } from "bun:test";
import { vantageRecommendation } from "../src/recommendation.ts";
import { RECOMMENDATIONS_PAGE } from "./fixtures.ts";

const RAW = RECOMMENDATIONS_PAGE.recommendations[0];

describe("vantageRecommendation", () => {
  it("maps the documented recommendation", () => {
    expect(vantageRecommendation(RAW)).toEqual({
      id: "rec_example_1",
      provider: "aws",
      accountId: "123456789012",
      service: "Amazon EC2",
      resource: null,
      description: "Rightsize an over-provisioned EC2 instance",
      type: "aws:ec2:co-rightsizing",
      category: "ec2_compute_optimizer_recommender",
      saving: { amount: 100, period: "month", currency: "USD" },
      resourcesAffected: 3,
      createdAt: "2026-11-01T00:00:00Z",
      documentationUrl: "https://handbook.vantage.sh/aws/services/ec2-pricing/",
      status: null,
    });
  });

  it("returns null without a token", () => {
    expect(vantageRecommendation({ ...RAW, token: "" })).toBeNull();
    expect(vantageRecommendation({ ...RAW, token: undefined })).toBeNull();
    expect(vantageRecommendation(null)).toBeNull();
  });

  it("keeps type and category apart", () => {
    const rec = vantageRecommendation({ ...RAW, type: "t", category: null });
    expect(rec?.type).toBe("t");
    expect(rec?.category).toBeNull();
  });

  it("keeps the currency when the saving is missing", () => {
    expect(vantageRecommendation({ ...RAW, potential_savings: undefined })?.saving).toEqual({
      amount: null,
      period: "month",
      currency: "USD",
    });
  });

  it("refuses a non-finite resources count", () => {
    expect(
      vantageRecommendation({ ...RAW, resources_affected_count: "3" })?.resourcesAffected,
    ).toBe(null);
  });

  it("carries the status when the reply has one", () => {
    expect(vantageRecommendation({ ...RAW, status: "active" })?.status).toBe("active");
  });
});
