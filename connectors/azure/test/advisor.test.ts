import { describe, expect, it, test } from "bun:test";
import { recommendationPage, toRecommendation } from "../src/advisor.ts";
import { ARM, armCalls, azure, SUB, text, useAzureTools } from "./azure-harness.ts";

const NAME = "2e7c72b2d7987ec224a1ebae03398b0fbdaa9a5a6a762e6fcf1c806599744b45";
const RESOURCE = `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm`;
export const REC_ID = `${RESOURCE}/providers/Microsoft.Advisor/recommendations/${NAME}`;

/** Shaped on the documentation's list sample (Recommendations - List, 2026-10-01), as a Cost item. */
export const DOC_REC = {
  id: REC_ID,
  name: NAME,
  type: "Microsoft.Advisor/recommendations",
  properties: {
    category: "Cost",
    impact: "High",
    impactedField: "Microsoft.Compute/virtualMachines",
    impactedValue: "vm",
    recommendationTypeId: "e10b1381-5f0a-47ff-8c7b-37bd13d7c974",
    recommendationStatus: "New",
    lastUpdated: "2026-11-24T22:24:43.3216408Z",
    shortDescription: {
      problem: "Right-size or shut down underutilized virtual machines",
      solution: "Resize",
    },
    resourceMetadata: { resourceId: RESOURCE },
    learnMoreLink: "https://aka.ms/aa_lowusagerec_learnmore",
    extendedProperties: {
      savingsAmount: "41.5",
      savingsCurrency: "USD",
      annualSavingsAmount: "498",
    },
  },
};

describe("toRecommendation", () => {
  test("reads a cost recommendation into the cost kit's shape", () => {
    expect(toRecommendation(DOC_REC)).toEqual({
      id: REC_ID,
      provider: "azure",
      accountId: SUB,
      service: "Microsoft.Compute/virtualMachines",
      resource: RESOURCE,
      description: "Right-size or shut down underutilized virtual machines",
      type: "e10b1381-5f0a-47ff-8c7b-37bd13d7c974",
      category: "Cost",
      saving: { amount: 41.5, period: "month", currency: "USD" },
      resourcesAffected: null,
      createdAt: "2026-11-24T22:24:43.3216408Z",
      documentationUrl: "https://aka.ms/aa_lowusagerec_learnmore",
      status: "New",
    });
  });

  test("guesses nothing: a saving that is not a number is null; an item with no id is skipped", () => {
    const r = toRecommendation({
      ...DOC_REC,
      properties: {
        ...DOC_REC.properties,
        extendedProperties: { savingsAmount: "n/a", savingsCurrency: "dollars" },
      },
    });
    expect(r?.saving).toEqual({ amount: null, period: "month", currency: null });
    expect(toRecommendation({ properties: {} })).toBeNull();
    expect(
      recommendationPage({ value: [DOC_REC, {}], nextLink: `${ARM}/x?$skipToken=s2` }),
    ).toMatchObject({
      items: [{ id: REC_ID }],
      nextCursor: "s2",
      skipped: 1,
    });
  });
});

describe("the Advisor read tools", () => {
  const t = useAzureTools();

  it("azure_advisor_cost_recommendation_list asks for Cost only, with $top and $skipToken", async () => {
    const stub = azure(() => JSON.stringify({ value: [DOC_REC] }));
    const out = JSON.parse(
      await text(() =>
        t
          .tools()
          .call("azure_advisor_cost_recommendation_list", {
            subscriptionId: SUB,
            top: 10,
            cursor: "a&b",
          }),
      ),
    );
    expect(out.items[0].id).toBe(REC_ID);
    expect(armCalls(stub)[0]?.url).toBe(
      `${ARM}/subscriptions/${SUB}/providers/Microsoft.Advisor/recommendations?api-version=2026-10-01&$filter=Category%20eq%20%27Cost%27&$top=10&$skipToken=a%26b`,
    );
  });

  it("azure_advisor_recommendation_get reads one by its ARM id; a 404 says not found", async () => {
    const stub = azure(() => JSON.stringify(DOC_REC));
    const out = JSON.parse(
      await text(() => t.tools().call("azure_advisor_recommendation_get", { id: REC_ID })),
    );
    expect(out.status).toBe("New");
    expect(armCalls(stub)[0]?.url).toBe(`${ARM}${REC_ID}?api-version=2026-10-01`);
    azure(() => ({ status: 404, body: "{}" }));
    expect(
      await text(() => t.tools().call("azure_advisor_recommendation_get", { id: REC_ID })),
    ).toContain("no Advisor recommendation");
  });

  it("a subscription-level id is accepted; an id that is not an Advisor recommendation is refused unasked", async () => {
    const stub = azure(() => JSON.stringify(DOC_REC));
    await text(() =>
      t.tools().call("azure_advisor_recommendation_get", {
        id: `/subscriptions/${SUB}/providers/Microsoft.Advisor/recommendations/${NAME}`,
      }),
    );
    expect(armCalls(stub)).toHaveLength(1);
    expect(
      await text(() => t.tools().call("azure_advisor_recommendation_get", { id: RESOURCE })),
    ).toContain("recommendation id");
    expect(armCalls(stub)).toHaveLength(1);
  });
});
