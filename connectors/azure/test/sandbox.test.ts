import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runSandboxContractTests } from "@nimbus-dev/sdk/testing";
import { captureTools } from "../../../scripts/connector-tool-harness.ts";
import { LIVE_TEST_TIMEOUT_MS, liveSandboxGate } from "../../../scripts/sandbox-live-env.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerAzureTools } from "../src/tools.ts";

const manifestPath = resolve(fileURLToPath(import.meta.url), "../../nimbus.extension.json");

describe.skipIf(!process.env["NIMBUS_TEST_HARNESS"])("sandbox contract", () => {
  it("respects declared permissions", async () => {
    await expect(runSandboxContractTests(manifestPath)).resolves.toBeUndefined();
  });
});

/**
 * LIVE: the five cost reads against one subscription, signed in as the connector signs in (a
 * service principal from AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET, else `az login`).
 * Nothing is written. A budget and a recommendation are read back only when the subscription has
 * one. Runs only under `bun run test:sandbox` with the variable set.
 */
const live = liveSandboxGate("azure live cost reads", ["AZURE_SANDBOX_SUBSCRIPTION_ID"]);

describe.skipIf(!live.enabled)(live.title, () => {
  const sub = live.values["AZURE_SANDBOX_SUBSCRIPTION_ID"] ?? "";
  const scope = `/subscriptions/${sub}`;

  /** The live reads in gateway mode, where a read needs no prompt. */
  async function reads(
    body: (
      call: (tool: string, args: Record<string, unknown>) => Promise<unknown>,
    ) => Promise<void>,
  ) {
    resetConnectorModeForTests();
    setConnectorMode("gateway");
    try {
      const tools = captureTools(registerAzureTools);
      await body((tool, args) => tools.callJson(tool, args));
    } finally {
      resetConnectorModeForTests();
    }
  }

  it(
    "reads a week of daily spend, the budgets and one of them",
    async () => {
      await reads(async (call) => {
        const day = 24 * 60 * 60 * 1000;
        const spend = (await call("azure_cost_list", {
          scope,
          sinceMs: Date.now() - 7 * day,
          untilMs: Date.now() - day,
        })) as { items: unknown[]; skipped: number };
        expect(Array.isArray(spend.items)).toBe(true);
        expect(spend.skipped).toBe(0);
        const budgets = (await call("azure_budget_list", { scope })) as {
          items: { name: string }[];
        };
        expect(Array.isArray(budgets.items)).toBe(true);
        const first = budgets.items[0];
        if (first !== undefined) {
          const one = (await call("azure_budget_get", { scope, name: first.name })) as {
            name: string;
          };
          expect(one.name).toBe(first.name);
        }
      });
    },
    LIVE_TEST_TIMEOUT_MS,
  );

  it(
    "reads the cost recommendations and one of them",
    async () => {
      await reads(async (call) => {
        const recs = (await call("azure_advisor_cost_recommendation_list", {
          subscriptionId: sub,
          top: 5,
        })) as { items: { id: string; category: string | null }[] };
        expect(recs.items.every((r) => r.category === "Cost")).toBe(true);
        const first = recs.items[0];
        if (first !== undefined) {
          const one = (await call("azure_advisor_recommendation_get", { id: first.id })) as {
            id: string;
          };
          expect(one.id.toLowerCase()).toBe(first.id.toLowerCase());
        }
      });
    },
    LIVE_TEST_TIMEOUT_MS,
  );
});
