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
import { datadogSite } from "../src/client.ts";
import { registerDatadogTools } from "../src/tools.ts";

const manifestPath = resolve(fileURLToPath(import.meta.url), "../../nimbus.extension.json");

describe.skipIf(!process.env["NIMBUS_TEST_HARNESS"])("sandbox contract", () => {
  it("respects declared permissions", async () => {
    await expect(runSandboxContractTests(manifestPath)).resolves.toBeUndefined();
  });
});

/** Run `body` with the connector mode locked to `mode`, then put the mode back to unset. */
async function inMode<T>(mode: ConnectorMode, body: () => Promise<T>): Promise<T> {
  resetConnectorModeForTests();
  setConnectorMode(mode);
  try {
    return await body();
  } finally {
    resetConnectorModeForTests();
  }
}

const read = (tool: string, args: Record<string, unknown>): Promise<unknown> =>
  inMode("gateway", () => captureTools(registerDatadogTools).callJson(tool, args));

const write = (scope: string, tool: string, args: Record<string, unknown>) =>
  inMode("standalone", () =>
    approvedStandaloneWrite(
      registerDatadogTools,
      { NIMBUS_MCP_DATADOG_WRITE_SCOPE: scope },
      tool,
      args,
    ),
  );

const itemsOf = (page: unknown): Record<string, unknown>[] =>
  (page as { items: Record<string, unknown>[] }).items;

/** LIVE: every cost read, against the organization the two keys open. Nothing is changed. */
const reads = liveSandboxGate("datadog live reads", ["DD_API_KEY", "DD_APP_KEY"]);

describe.skipIf(!reads.enabled)(reads.title, () => {
  it(
    "reads metrics, tag keys, a week of cost, anomalies, recommendations and budgets",
    async () => {
      const metrics = itemsOf(await read("datadog_cost_metric_list", {}));
      expect(await read("datadog_cost_tag_key_list", {})).toMatchObject({
        items: expect.any(Array),
      });
      const metric = metrics[0]?.["metric"];
      if (typeof metric === "string") {
        // Quoted, negated and grouped at once: the query form no Datadog page shows whole.
        const costs = await read("datadog_cost_list", {
          metric,
          groupBy: ["service"],
          filters: { "!service": ["nimbus no such service"] },
        });
        expect(costs).toMatchObject({ items: expect.any(Array), skipped: 0 });
        console.error(
          `[live sandbox] datadog: ${metric} held ${String(itemsOf(costs).length)} cost rows`,
        );
      }
      const anomalies = itemsOf(await read("datadog_cost_anomaly_list", { limit: 5 }));
      const anomalyId = anomalies[0]?.["id"];
      if (anomalyId !== undefined) {
        expect(await read("datadog_cost_anomaly_get", { anomalyId })).toMatchObject({
          id: anomalyId,
        });
      }
      expect(await read("datadog_cost_recommendation_list", { limit: 5 })).toMatchObject({
        items: expect.any(Array),
      });
      const budgetId = itemsOf(await read("datadog_budget_list", {}))[0]?.["id"];
      if (budgetId !== undefined) {
        expect(await read("datadog_budget_get", { budgetId })).toMatchObject({ id: budgetId });
      }
    },
    LIVE_TEST_TIMEOUT_MS,
  );
});

/**
 * LIVE: creates ONE throwaway budget on the metric DATADOG_SANDBOX_COST_METRIC names, adds a month
 * to it, checks that the first month is still there (Datadog does not say whether a write merges or
 * replaces entries), and deletes it, each through the real consent flow. The months are next year's.
 */
const writes = liveSandboxGate("datadog live writes: budget create, update, delete", [
  "DD_API_KEY",
  "DD_APP_KEY",
  "DATADOG_SANDBOX_COST_METRIC",
]);

describe.skipIf(!writes.enabled)(writes.title, () => {
  it(
    "creates a throwaway budget, adds a month, reads both back, and deletes it",
    async () => {
      const name = sandboxName(crypto.randomUUID());
      const year = String(new Date().getUTCFullYear() + 1);
      let budgetId: string | undefined;
      // The create runs inside the cleanup, which finds the budget by name when no id came back:
      // a reply this connector could not confirm may still have made one.
      await withCleanup(
        () => `Datadog budget ${budgetId ?? "(id unknown)"} (${name}) should be deleted`,
        async () => {
          const created = await write(`site:${datadogSite()}`, "datadog_budget_create", {
            name,
            metric: writes.values["DATADOG_SANDBOX_COST_METRIC"] ?? "",
            entries: [{ month: `${year}-01`, amount: 1 }],
          });
          const id = (created.answer as { budget?: { id?: unknown } }).budget?.id;
          expect(typeof id).toBe("string");
          budgetId = String(id);
          const updated = await write(`budget:${budgetId}`, "datadog_budget_update", {
            budgetId,
            entries: [{ month: `${year}-02`, amount: 2 }],
          });
          expect(updated.answer).toMatchObject({ ok: true });
          const budget = (await read("datadog_budget_get", { budgetId })) as {
            entries: { month: string; amount: number }[];
          };
          const entries = budget.entries.map(({ month, amount }) => ({ month, amount }));
          expect(entries.sort((a, b) => a.month.localeCompare(b.month))).toEqual([
            { month: `${year}-01`, amount: 1 },
            { month: `${year}-02`, amount: 2 },
          ]);
        },
        async () => {
          const found =
            budgetId ??
            itemsOf(await read("datadog_budget_list", {})).find((b) => b["name"] === name)?.["id"];
          if (typeof found !== "string") return;
          const deleted = await write(`budget:${found}`, "datadog_budget_delete", {
            budgetId: found,
          });
          expect(deleted.answer).toEqual({ ok: true, budgetId: found });
        },
      );
    },
    LIVE_TEST_TIMEOUT_MS,
  );
});
