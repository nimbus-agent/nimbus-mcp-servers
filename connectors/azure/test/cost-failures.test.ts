/** What the azure cost tools answer when a reply is not the expected one or a change is refused. */

import { describe, expect, test } from "bun:test";
import { approvedStandaloneWrite, stubSpawn } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { toRecommendation } from "../src/advisor.ts";
import { queryRows } from "../src/cost-query.ts";
import { registerAzureTools } from "../src/tools.ts";
import { azure, SCOPE, SP, SUB, text, useAzureTools } from "./azure-harness.ts";

const { tools } = useAzureTools(() => setConnectorMode("gateway"));

const REC_ID = `${SCOPE}/providers/Microsoft.Advisor/recommendations/r-1`;

/**
 * One standalone write, approved, against an ARM that answers every request with `reply`. Gives
 * back what the audit record holds as the state before the write.
 */
async function preStateOf(
  scope: string,
  tool: string,
  args: Record<string, unknown>,
  reply: string,
): Promise<unknown> {
  resetConnectorModeForTests();
  setConnectorMode("standalone");
  azure(() => reply);
  const run = await approvedStandaloneWrite(
    registerAzureTools,
    { ...SP, NIMBUS_MCP_AZURE_WRITE_SCOPE: scope },
    tool,
    args,
  );
  return run.audit.find((e) => e.outcome === "executed")?.detail["preState"];
}

describe("a record that cannot be read before a write is audited as not captured", () => {
  test("a budget that is not an object", async () => {
    const preState = await preStateOf(
      `budget:${SCOPE}/monthly`,
      "azure_budget_delete",
      { scope: SCOPE, name: "monthly" },
      "[]",
    );
    expect(preState).toEqual({ captureFailed: "Azure returned no readable budget for monthly" });
  });

  test("a recommendation that is not an object", async () => {
    const preState = await preStateOf(
      `advisor-recommendation:${REC_ID}`,
      "azure_advisor_recommendation_dismiss",
      { id: REC_ID },
      "[]",
    );
    expect(preState).toEqual({ captureFailed: "Azure returned no readable recommendation" });
  });
});

describe("an ARM failure", () => {
  test("on a budget update that is not a conflict is passed on", async () => {
    azure((req) =>
      req.method === "PUT"
        ? { status: 500, body: "boom" }
        : JSON.stringify({ properties: { amount: 1, category: "Cost", timeGrain: "Monthly" } }),
    );
    expect(
      await text(() =>
        tools().call("azure_budget_update", { scope: SCOPE, name: "monthly", amount: 2 }),
      ),
    ).toContain("500: boom");
  });

  test("on a single read that is throttled says so", async () => {
    azure(() => ({ status: 429, body: "" }));
    expect(
      await text(() => tools().call("azure_budget_get", { scope: SCOPE, name: "monthly" })),
    ).toBe("Azure is throttling these requests (429): try again later");
  });
});

describe("odd replies", () => {
  test("a node pool reply that is not an object is 'node pool not found'", async () => {
    const stub = stubSpawn({ stdout: "[]" });
    try {
      await expect(
        tools().call("azure_aks_node_pool_get", {
          subscriptionId: SUB,
          resourceGroup: "rg",
          clusterName: "c",
          poolName: "np",
        }),
      ).rejects.toThrow("node pool not found");
    } finally {
      stub.restore();
    }
  });

  test("a recommendation whose id is not an ARM id has no account, and empty fields", () => {
    expect(toRecommendation({ id: "odd", properties: "not an object" })).toMatchObject({
      id: "odd",
      accountId: null,
      service: null,
    });
  });

  test("a query reply that is not an object has no Cost column", () => {
    expect(() => queryRows("nonsense", [])).toThrow("no Cost column");
  });
});
