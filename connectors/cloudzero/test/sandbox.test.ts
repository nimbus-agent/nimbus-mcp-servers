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
import { registerCloudzeroTools } from "../src/tools.ts";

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

/** Lock the connector mode to `mode`, inside an {@link inMode} body that needs both. */
function switchMode(mode: ConnectorMode): void {
  resetConnectorModeForTests();
  setConnectorMode(mode);
}

/** The `id` of the first item of a list page, or undefined when the page is empty. */
function firstId(page: unknown): string | undefined {
  const items = (page as { items?: { id?: unknown }[] }).items ?? [];
  const id = items[0]?.id;
  return typeof id === "string" ? id : undefined;
}

/**
 * LIVE: the reads, against the organization CLOUDZERO_API_KEY opens, with CLOUDZERO_TEST_KEY unset
 * (test mode would show only test data). One cost call at most: CloudZero allows 60 a day. A get
 * runs only when its list returned an id: an organization with no budgets or insights is valid.
 */
const reads = liveSandboxGate("cloudzero live reads", ["CLOUDZERO_API_KEY"]);

describe.skipIf(!reads.enabled)(reads.title, () => {
  it(
    "lists dimensions, views, budgets, insights and recommendations, and one cost page",
    () =>
      inMode("gateway", async () => {
        const saved = process.env["CLOUDZERO_TEST_KEY"];
        delete process.env["CLOUDZERO_TEST_KEY"];
        try {
          const tools = captureTools(registerCloudzeroTools);
          expect(await tools.callJson("cloudzero_dimension_list", {})).toMatchObject({
            items: expect.any(Array),
          });
          const costs = await tools.callJson("cloudzero_cost_list", { groupBy: ["Service"] });
          expect(costs).toMatchObject({ items: expect.any(Array), skipped: expect.any(Number) });
          console.error(
            `[live sandbox] cloudzero: a cost page held ${(costs as { items: unknown[] }).items.length} rows, ${(costs as { skipped: number }).skipped} skipped`,
          );
          for (const [list, get, arg] of [
            ["cloudzero_view_list", "cloudzero_view_get", "viewId"],
            ["cloudzero_budget_list", "cloudzero_budget_get", "budgetId"],
            ["cloudzero_insight_list", "cloudzero_insight_get", "insightId"],
            ["cloudzero_recommendation_list", "cloudzero_recommendation_get", "recommendationId"],
          ] as const) {
            const page = await tools.callJson(list, { limit: 5 });
            expect(page).toMatchObject({ items: expect.any(Array), skipped: expect.any(Number) });
            const id = firstId(page);
            if (id !== undefined) {
              expect(await tools.callJson(get, { [arg]: id })).toMatchObject({ id });
            }
          }
        } finally {
          if (saved !== undefined) process.env["CLOUDZERO_TEST_KEY"] = saved;
        }
      }),
    LIVE_TEST_TIMEOUT_MS,
  );
});

/**
 * LIVE: creates ONE throwaway budget on the view CLOUDZERO_SANDBOX_VIEW_ID names, adds a month to
 * it, reads it back, and deletes it, each through the real consent flow, in CloudZero's TEST MODE
 * (CLOUDZERO_TEST_KEY), whose data is isolated and kept about an hour. The months are far in the
 * future. Whether a live view is visible to a test-mode create is UNVERIFIED: if CloudZero answers
 * the create with a 404, the run says so and ends there; a 400 (a body CloudZero refuses) fails it.
 */
const writes = liveSandboxGate("cloudzero live writes (test mode): budget create, update, delete", [
  "CLOUDZERO_API_KEY",
  "CLOUDZERO_TEST_KEY",
  "CLOUDZERO_SANDBOX_VIEW_ID",
]);

describe.skipIf(!writes.enabled)(writes.title, () => {
  const viewId = writes.values["CLOUDZERO_SANDBOX_VIEW_ID"] ?? "";

  it(
    "creates a throwaway budget, adds a month, reads the union back, and deletes it",
    () =>
      inMode("standalone", async () => {
        const name = sandboxName("cloudzero");
        let created: Awaited<ReturnType<typeof approvedStandaloneWrite>>;
        try {
          created = await approvedStandaloneWrite(
            registerCloudzeroTools,
            { NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE: `view:${viewId}` },
            "cloudzero_budget_create",
            { name, viewId, monthlyLimits: [{ month: "2099-01", amount: 1 }] },
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          if (/^CloudZero POST \/v2\/budgets 404:/.test(message)) {
            console.error(
              `[live sandbox] cloudzero: SKIPPED, a test-mode create could not use view ${viewId}: ${message}`,
            );
            return;
          }
          throw err;
        }

        // The id is looked up inside the cleanup, and the cleanup falls back to finding the budget
        // by name, so a failing assertion or an unreadable reply still deletes it.
        let budgetId: string | undefined;
        const findByName = async (): Promise<string | undefined> => {
          switchMode("gateway");
          const tools = captureTools(registerCloudzeroTools);
          const page = (await tools.callJson("cloudzero_budget_list", { limit: 500 })) as {
            items: { id: string; name: string }[];
          };
          return page.items.find((b) => b.name === name)?.id;
        };
        await withCleanup(
          () =>
            `CloudZero test-mode budget ${budgetId ?? "(id unknown)"} (${name}) should be deleted`,
          async () => {
            const id = (created.answer as { budget?: { id?: unknown } }).budget?.id;
            expect(typeof id).toBe("string");
            budgetId = String(id);
            expect(created.chain.ok).toBe(true);
            const scope = { NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE: `budget:${budgetId}` };
            const updated = await approvedStandaloneWrite(
              registerCloudzeroTools,
              scope,
              "cloudzero_budget_update",
              { budgetId, monthlyLimits: [{ month: "2099-02", amount: 2 }] },
            );
            expect(updated.answer).toMatchObject({ ok: true });
            switchMode("gateway");
            const read = await captureTools(registerCloudzeroTools).callJson(
              "cloudzero_budget_get",
              { budgetId },
            );
            expect((read as { monthlyLimits: unknown }).monthlyLimits).toEqual([
              { month: "2099-01", amount: 1 },
              { month: "2099-02", amount: 2 },
            ]);
          },
          async () => {
            const id = budgetId ?? (await findByName());
            switchMode("standalone");
            if (id === undefined) throw new Error(`no budget named ${name} to delete`);
            const deleted = await approvedStandaloneWrite(
              registerCloudzeroTools,
              { NIMBUS_MCP_CLOUDZERO_WRITE_SCOPE: `budget:${id}` },
              "cloudzero_budget_delete",
              { budgetId: id },
            );
            expect(deleted.answer).toEqual({ ok: true, budgetId: id, testMode: true });
          },
        );
      }),
    LIVE_TEST_TIMEOUT_MS,
  );
});
