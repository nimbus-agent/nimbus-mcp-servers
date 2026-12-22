import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { FetchStub } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { calls, configured, graphqlOf, stubGraphql, toolsAt } from "./fixtures.ts";

const TAGS = "env: mgmt, owner: jane.doe";
const GUID = "1e5be4be-bdc4-4c43-b0cc-bdbb05c91652";
const VM = `/subscriptions/${GUID}/resourcegroups/rg/providers/microsoft.compute/virtualmachines/vm-1`;
const account = { accountId: "146708650527", name: "CloudHealth" };

const instance = (current: string, best: string) => ({
  terminateRecommendation: false,
  currentUtilizationStatus: "UNDER_TARGET",
  currentMetrics: [
    { metricName: "avg_cpu", aggregation: "AVG", value: 0.55, status: "UNDER_TARGET" },
    { metricName: "avg_mem", aggregation: "AVG", value: null, status: "UNKNOWN" },
  ],
  options: [
    { bestFit: false, instanceType: { name: "other" } },
    { bestFit: true, instanceType: { name: best } },
  ],
  currentMonthlyPrice: 1344.06,
  projectedMonthlyPrice: 28,
  projectedMonthlySavings: 1316.06,
  targetAsset: {
    id: "5841182823626",
    awsInstanceId: "i-091905985eee651c4",
    name: "worker",
    tags: TAGS,
    account,
    instanceType: { name: current },
  },
});

const EC2 = instance("r5ad.24xlarge", "r5ad.large");
const EBS = {
  ...EC2,
  options: [
    {
      bestFit: true,
      name: "GP3",
      provisionedStorageInGB: 128,
      provisionedIOPS: 3000,
      provisionedThroughput: 125,
      throughputUnit: "MiB/sec",
    },
  ],
  currentMonthlyPrice: "12.8",
  projectedMonthlyPrice: "10.24",
  projectedMonthlySavings: "2.56",
  targetAsset: {
    id: "7",
    volumeId: "vol-03d1",
    name: "data",
    volumeType: "GP2",
    provisionedStorageInGB: 4000,
    provisionedIOPS: 12000,
    provisionedThroughput: null,
    tags: TAGS,
    account,
  },
};
const S3 = {
  terminateRecommendation: false,
  currentUtilizationStatus: "NOT_APPLICABLE",
  currentMetrics: [],
  options: [{ bestFit: true, storageClass: "S3 - Glacier Instant Retrieval" }],
  currentCost: 27548.318,
  projectedCost: "8247.043",
  projectedSavingsByCost: "19301.275",
  targetAsset: { id: "8", name: "bills", storageClass: "S3 - Standard", tags: TAGS, account },
};
const AZURE = {
  ...EC2,
  options: [{ bestFit: true, instanceType: { name: "Standard_E4s_v3" } }],
  targetAsset: {
    id: "9",
    azureInstanceId: VM,
    name: "vm-1",
    subscription: { accountId: "5841155525099", name: "test03" },
    instanceType: { name: "Standard_D8s_v3" },
  },
};

const shared = {
  id: "5841182823626",
  provider: "AWS",
  accountId: "146708650527",
  accountName: "CloudHealth",
  service: "EC2",
  resource: "i-091905985eee651c4",
  resourceName: "worker",
  description: "r5ad.24xlarge to r5ad.large",
  type: "resize",
  category: "rightsizing",
  saving: { amount: 1316.06, period: "month", currency: null },
  savingBasis: "list price",
  current: "r5ad.24xlarge",
  recommended: "r5ad.large",
  currentMonthlyPrice: 1344.06,
  projectedMonthlyPrice: 28,
  metrics: [
    { name: "avg_cpu", aggregation: "AVG", value: 0.55, status: "UNDER_TARGET" },
    { name: "avg_mem", aggregation: "AVG", value: null, status: "UNKNOWN" },
  ],
  resourcesAffected: null,
  createdAt: null,
  documentationUrl: null,
  status: "UNDER_TARGET",
};

let http: FetchStub | undefined;

const page = (nodes: unknown[], pageInfo: unknown = { endCursor: "x", hasNextPage: false }) => ({
  rightsizingRecommendations: {
    edges: nodes.map((node) => ({ node })),
    totalCount: 676,
    pageInfo,
  },
});

function list(args: Record<string, unknown>, data: unknown): Promise<unknown> {
  http?.restore();
  http = stubGraphql(() => data);
  return configured(() => toolsAt().callJson("cloudhealth_recommendation_list", args));
}

const sent = () => graphqlOf(http === undefined ? undefined : calls(http)[0]);

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("cloudhealth_recommendation_list", () => {
  it.each<[string, unknown, Record<string, unknown>]>([
    ["AWS_EC2", EC2, shared],
    ["AWS_RDS", EC2, { ...shared, service: "RDS" }],
    [
      "AWS_EBS",
      EBS,
      {
        ...shared,
        id: "7",
        service: "EBS",
        resource: "vol-03d1",
        resourceName: "data",
        description: "GP2 4000 GB 12000 IOPS to GP3 128 GB 3000 IOPS 125 MiB/sec",
        saving: { amount: 2.56, period: "month", currency: null },
        current: "GP2 4000 GB 12000 IOPS",
        recommended: "GP3 128 GB 3000 IOPS 125 MiB/sec",
        currentMonthlyPrice: 12.8,
        projectedMonthlyPrice: 10.24,
      },
    ],
    [
      "AWS_S3",
      S3,
      {
        ...shared,
        id: "8",
        service: "S3",
        resource: "bills",
        resourceName: "bills",
        description: "S3 - Standard to S3 - Glacier Instant Retrieval",
        type: "storage class",
        saving: { amount: 19301.275, period: "month", currency: null },
        savingBasis: "actual cost",
        current: "S3 - Standard",
        recommended: "S3 - Glacier Instant Retrieval",
        currentMonthlyPrice: 27548.318,
        projectedMonthlyPrice: 8247.043,
        metrics: [],
        status: "NOT_APPLICABLE",
      },
    ],
    [
      "AZURE_VM",
      AZURE,
      {
        ...shared,
        id: "9",
        provider: "Azure",
        accountId: GUID,
        accountName: "test03",
        service: "Virtual Machines",
        resource: VM,
        resourceName: "vm-1",
        description: "Standard_D8s_v3 to Standard_E4s_v3",
        current: "Standard_D8s_v3",
        recommended: "Standard_E4s_v3",
      },
    ],
  ])("maps %s, without its tags", async (assetType, node, expected) => {
    const answer = await list({ assetType }, page([node, { targetAsset: null }]));
    expect(answer).toEqual({ items: [expected], nextCursor: null, skipped: 1, totalCount: 676 });
    expect(sent().query).not.toContain("tags");
    const target = assetType === "AWS_S3" ? "system" : "system_avg";
    expect(sent().variables).toEqual({
      requestInput: {
        assetType,
        efficiencyTarget: `crn:0:rightsizing/${assetType}_EfficiencyTarget:${target}`,
        evaluationDuration: assetType === "AWS_S3" ? "LAST_4_WEEKS" : "LAST_7_DAYS",
        returnAllInstances: false,
      },
      first: 50,
      sortRules: [{ field: "projectedMonthlySavings", direction: "DESC" }],
    });
  });

  it("asks for each type's own fields", async () => {
    await list({ assetType: "AWS_S3" }, page([]));
    expect(sent().query).toContain("... on S3Bucket {");
    expect(sent().query).toContain("projectedSavingsByCost");
    expect(sent().query).not.toContain("projectedMonthlySavings");
    await list({ assetType: "AWS_EC2" }, page([]));
    expect(sent().query).toContain("... on EC2InstanceRecommendedOption {");
    expect(sent().query).not.toContain("ByCost");
  });

  it("describes a termination, and a resource without a best fit", async () => {
    const answer = await list(
      { assetType: "AWS_EC2" },
      page([
        { ...EC2, terminateRecommendation: true },
        { ...EC2, options: [{ bestFit: false, instanceType: { name: "other" } }] },
      ]),
    );
    expect(answer).toMatchObject({
      items: [
        { type: "terminate", recommended: null, description: "terminate r5ad.24xlarge" },
        { type: "resize", recommended: null, description: "r5ad.24xlarge: no best-fit option" },
      ],
    });
  });

  it("pages, and does not read a lost cursor as the last page", async () => {
    const more = page([], { endCursor: "next==", hasNextPage: true });
    expect(await list({ assetType: "AWS_EC2", cursor: "here==" }, more)).toMatchObject({
      nextCursor: "next==",
    });
    expect(sent().variables["after"]).toBe("here==");
    for (const pageInfo of [{ hasNextPage: true, endCursor: null }, null]) {
      await expect(list({ assetType: "AWS_EC2" }, page([], pageInfo))).rejects.toThrow("next page");
    }
  });

  it.each([
    ["AWS_EC2", "LAST_60_DAYS", true],
    ["AWS_RDS", "LAST_14_DAYS", false],
    ["AWS_EBS", "LAST_14_DAYS", true],
    ["AZURE_VM", "PREV_MONTH", false],
    ["AWS_S3", "LAST_7_DAYS", false],
  ])("%s over %s is allowed: %p", async (assetType, evaluationDuration, allowed) => {
    const run = list({ assetType, evaluationDuration }, page([]));
    if (allowed) {
      await run;
      expect(sent().variables["requestInput"]).toMatchObject({ evaluationDuration });
    } else {
      await expect(run).rejects.toThrow(`${assetType} takes evaluationDuration`);
      expect(http?.calls).toHaveLength(0);
    }
  });
});
