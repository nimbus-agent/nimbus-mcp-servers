import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runSandboxContractTests } from "@nimbus-dev/sdk/testing";
import { approvedStandaloneWrite, captureTools } from "../../../scripts/connector-tool-harness.ts";
import {
  LIVE_TEST_TIMEOUT_MS,
  liveSandboxGate,
  sandboxName,
  withCleanup,
} from "../../../scripts/sandbox-live-env.ts";
import {
  type ConnectorMode,
  resetConnectorModeForTests,
  setConnectorMode,
} from "../../../shared/connector-mode.ts";
import { createJsonGetter } from "../../../shared/env-json-api.ts";
import { allocationHost, allocationJsonConfig } from "../../../shared/k8s-allocation.ts";
import {
  budgetData,
  hasMaskedRecipient,
  type KubecostBudget,
  kubecostBudget,
} from "../src/budget.ts";
import { KUBECOST_API, registerKubecostTools } from "../src/tools.ts";

const manifestPath = resolve(fileURLToPath(import.meta.url), "../../nimbus.extension.json");

describe.skipIf(!process.env["NIMBUS_TEST_HARNESS"])("sandbox contract", () => {
  it("respects declared permissions", async () => {
    await expect(runSandboxContractTests(manifestPath)).resolves.toBeUndefined();
  });
});

/**
 * Run `body` with the connector mode locked to `mode`. Not a beforeAll/afterAll pair: Bun counts a
 * skipped describe's hooks as skipped tests.
 */
async function inMode(mode: ConnectorMode, body: () => Promise<void>): Promise<void> {
  resetConnectorModeForTests();
  setConnectorMode(mode);
  try {
    await body();
  } finally {
    resetConnectorModeForTests();
  }
}

/** The keys of a raw reply's first record, for the UNVERIFIED shapes: keys only, never values. */
function keysOf(value: unknown): string {
  return value !== null && typeof value === "object" ? Object.keys(value).sort().join(",") : "-";
}

function firstOf(root: unknown): unknown {
  const data = Array.isArray(root) ? root : (root as { data?: unknown } | null)?.data;
  return Array.isArray(data) ? data[0] : data;
}

/**
 * The service's budgets, read directly rather than through a captured tool, so it works in either
 * connector mode (a standalone test cannot capture through the gateway-mode harness).
 */
async function liveBudgets(): Promise<KubecostBudget[]> {
  const root = await createJsonGetter(allocationJsonConfig(KUBECOST_API))("/model/budgets");
  return budgetData(root, "Kubecost")
    .map(kubecostBudget)
    .filter((b): b is KubecostBudget => b !== null);
}

/** The id of the first budget in a list page, or undefined when the page is empty. */
function firstId(page: unknown): string | undefined {
  const id = (page as { items?: { id?: unknown }[] }).items?.[0]?.id;
  return typeof id === "string" ? id : undefined;
}

/**
 * LIVE: the budget and alert reads against the Kubecost KUBECOST_URL names (and KUBECOST_TOKEN,
 * when set). Read only. It also logs the KEYS of the raw replies, which settle the UNVERIFIED
 * shapes: the budget's type field name, the alert config's fields, and the status nesting.
 */
const reads = liveSandboxGate("kubecost live reads: budgets and alerts", ["KUBECOST_URL"]);

describe.skipIf(!reads.enabled)(reads.title, () => {
  it(
    "lists budgets, alert configs and alert status, and reads the first budget",
    () =>
      inMode("gateway", async () => {
        const tools = captureTools(registerKubecostTools);
        const budgets = await tools.callJson("kubecost_budget_list", { limit: 5 });
        expect(budgets).toMatchObject({ items: expect.any(Array), skipped: expect.any(Number) });
        const budgetId = firstId(budgets);
        if (budgetId !== undefined) {
          expect(await tools.callJson("kubecost_budget_get", { budgetId })).toMatchObject({
            id: budgetId,
          });
        }
        expect(await tools.callJson("kubecost_alert_list", {})).toMatchObject({
          alerts: expect.any(Array),
        });
        expect(await tools.callJson("kubecost_alert_status_list", {})).toMatchObject({
          items: expect.any(Array),
        });
        const raw = createJsonGetter(allocationJsonConfig(KUBECOST_API));
        const rawBudgets = budgetData(await raw("/model/budgets"), "Kubecost");
        console.error(
          `[live sandbox] kubecost: budgets with a masked or malformed recipient: ${rawBudgets.filter(hasMaskedRecipient).length} of ${rawBudgets.length}`,
        );
        for (const path of ["/model/budgets", "/model/alerts/configs", "/model/alerts/status"]) {
          const root = await raw(path);
          console.error(
            `[live sandbox] kubecost ${path}: reply keys ${keysOf(root)}; first record keys ${keysOf(firstOf(root))}`,
          );
        }
      }),
    LIVE_TEST_TIMEOUT_MS,
  );
});

/**
 * LIVE: creates ONE throwaway budget on the namespace KUBECOST_SANDBOX_NAMESPACE names, changes its
 * limit, and deletes it, each through the real consent flow. The limit is 1, so it may fire the
 * budget's alerts; it has no actions, so nobody is told.
 */
const writes = liveSandboxGate("kubecost live writes: budget create, update, delete", [
  "KUBECOST_URL",
  "KUBECOST_SANDBOX_NAMESPACE",
]);

describe.skipIf(!writes.enabled)(writes.title, () => {
  const namespace = writes.values["KUBECOST_SANDBOX_NAMESPACE"] ?? "";

  it(
    "creates a throwaway budget, changes it, and deletes it",
    () =>
      inMode("standalone", async () => {
        const name = sandboxName("kubecost");
        const created = await approvedStandaloneWrite(
          registerKubecostTools,
          { NIMBUS_MCP_KUBECOST_WRITE_SCOPE: `instance:${allocationHost("KUBECOST_URL")}` },
          "kubecost_budget_create",
          {
            name,
            budgetType: "allocations",
            values: { namespace: [namespace] },
            interval: "monthly",
            intervalDay: 1,
            spendLimit: 1,
          },
        );
        console.error(
          `[live sandbox] kubecost: the create's reply ${(created.answer as { budget?: unknown }).budget === null ? "named no budget" : "named the new budget"}`,
        );
        // The id comes from the create's reply, else from the list by the throwaway name. The
        // cleanup is in place before that lookup, and looks the budget up by name itself when the
        // id was never found, so a create whose reply named no budget still gets deleted.
        const replied = (created.answer as { budget?: { id?: unknown } | null }).budget?.id;
        let id = typeof replied === "string" ? replied : undefined;
        const byName = async (): Promise<string | undefined> =>
          (await liveBudgets()).find((b) => b.name === name)?.id;
        const scopeOf = (budgetId: string) => ({
          NIMBUS_MCP_KUBECOST_WRITE_SCOPE: `budget:${budgetId}`,
        });

        await withCleanup(
          () => `Kubecost budget ${id ?? "(id unknown)"} (${name}) should be deleted`,
          async () => {
            expect(created.chain.ok).toBe(true);
            id ??= await byName();
            expect(typeof id).toBe("string");
            const budgetId = String(id);
            const changed = await approvedStandaloneWrite(
              registerKubecostTools,
              scopeOf(budgetId),
              "kubecost_budget_update",
              { budgetId, spendLimit: 2 },
            );
            expect(changed.answer).toMatchObject({ ok: true });
            // The stored limit, read back, not the reply: a route that ignored the update would
            // still answer ok.
            const stored = (await liveBudgets()).find((b) => b.id === budgetId);
            expect(stored?.limit).toBe(2);
          },
          async () => {
            id ??= await byName();
            if (id === undefined) throw new Error(`no budget named ${name} was found to delete`);
            const budgetId = id;
            const deleted = await approvedStandaloneWrite(
              registerKubecostTools,
              scopeOf(budgetId),
              "kubecost_budget_delete",
              { budgetId },
            );
            expect(deleted.answer).toEqual({ ok: true, budgetId });
            const stillListed = (await liveBudgets()).some((b) => b.id === budgetId);
            console.error(
              `[live sandbox] kubecost: after DELETE /model/budget?id= the budget is ${stillListed ? "STILL LISTED" : "gone"}`,
            );
            expect(stillListed).toBe(false);
          },
        );
      }),
    LIVE_TEST_TIMEOUT_MS,
  );
});
