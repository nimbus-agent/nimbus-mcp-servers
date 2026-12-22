// A documentation-shaped Cost Optimization Hub recommendation
// (API_CostOptimizationHub_Recommendation.html) and cost-allocation tag
// (API_CostAllocationTag.html), never a live recording.
import { describe, expect, it } from "bun:test";
import { ceCostAllocationTag } from "../src/cost-explorer.ts";
import { cohRecommendation } from "../src/cost-hub.ts";

const ITEM = {
  recommendationId: "rec-abc",
  accountId: "123456789012",
  region: "us-east-1",
  resourceId: "i-0abc",
  resourceArn: "arn:aws:ec2:us-east-1:123456789012:instance/i-0abc",
  currentResourceType: "Ec2Instance",
  recommendedResourceType: "Ec2Instance",
  currentResourceSummary: "m5.xlarge",
  recommendedResourceSummary: "m5.large",
  estimatedMonthlySavings: 42.5,
  estimatedSavingsPercentage: 50,
  estimatedMonthlyCost: 85,
  currencyCode: "USD",
  implementationEffort: "Low",
  restartNeeded: true,
  actionType: "Rightsize",
  rollbackPossible: true,
  lastRefreshTimestamp: "2026-12-20T03:00:00Z",
  source: "ComputeOptimizer",
};

describe("cohRecommendation", () => {
  it("reads the documented item into the cost kit's recommendation", () => {
    expect(cohRecommendation(ITEM)).toEqual({
      id: "rec-abc",
      provider: "aws",
      accountId: "123456789012",
      service: "Ec2Instance",
      resource: "arn:aws:ec2:us-east-1:123456789012:instance/i-0abc",
      description: "Rightsize Ec2Instance: m5.xlarge → m5.large",
      type: "Rightsize",
      category: "ComputeOptimizer",
      saving: { amount: 42.5, period: "month", currency: "USD" },
      resourcesAffected: 1,
      createdAt: "2026-12-20T03:00:00Z",
      documentationUrl: null,
      status: null,
    });
  });

  it("falls back to the resource id, and to the action alone without summaries", () => {
    const r = cohRecommendation({
      ...ITEM,
      resourceArn: undefined,
      currentResourceSummary: undefined,
      recommendedResourceSummary: undefined,
    });
    expect([r?.resource, r?.description]).toEqual(["i-0abc", "Rightsize Ec2Instance"]);
  });

  it("a saving that is not a JSON number is null, never guessed", () => {
    expect(
      cohRecommendation({ ...ITEM, estimatedMonthlySavings: "42.5" })?.saving.amount,
    ).toBeNull();
  });

  it("an item without an id is not read", () => {
    expect(cohRecommendation({ ...ITEM, recommendationId: "" })).toBeNull();
  });
});

describe("ceCostAllocationTag", () => {
  it("reads the documented tag; one without a key is not read", () => {
    expect(
      ceCostAllocationTag({
        TagKey: "team",
        Type: "UserDefined",
        Status: "Active",
        LastUpdatedDate: "2026-12-01T00:00:00Z",
        LastUsedDate: "2026-12-20T00:00:00Z",
      }),
    ).toEqual({
      key: "team",
      type: "UserDefined",
      status: "Active",
      lastUpdatedDate: "2026-12-01T00:00:00Z",
      lastUsedDate: "2026-12-20T00:00:00Z",
    });
    expect(ceCostAllocationTag({ Status: "Active" })).toBeNull();
  });
});
