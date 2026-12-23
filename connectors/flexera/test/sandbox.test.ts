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
import { registerFlexeraTools } from "../src/tools.ts";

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

const read = (tool: string, args: Record<string, unknown> = {}): Promise<unknown> =>
  inMode("gateway", () => captureTools(registerFlexeraTools).callJson(tool, args));

const write = (scope: string, tool: string, args: Record<string, unknown>) =>
  inMode("standalone", () =>
    approvedStandaloneWrite(
      registerFlexeraTools,
      { NIMBUS_MCP_FLEXERA_WRITE_SCOPE: scope },
      tool,
      args,
    ),
  );

const itemsOf = (page: unknown): Record<string, unknown>[] =>
  (page as { items: Record<string, unknown>[] }).items;

const CREDENTIALS = ["FLEXERA_REFRESH_TOKEN", "FLEXERA_ORG_ID"];
const LIST = { items: expect.any(Array), skipped: 0 };

/** LIVE: every read, against the organization the variables name. Nothing is changed. */
const reads = liveSandboxGate("flexera live reads", CREDENTIALS);

describe.skipIf(!reads.enabled)(reads.title, () => {
  it(
    "reads cost, dimensions, billing centers, anomalies, recommendations and budgets",
    async () => {
      const dimensions = await read("flexera_cost_dimension_list");
      expect(dimensions).toMatchObject(LIST);
      const id = itemsOf(dimensions)[0]?.["id"];
      const groupBy = id === undefined ? [] : [id];
      expect(await read("flexera_cost_metric_list")).toMatchObject(LIST);
      expect(await read("flexera_billing_center_list")).toMatchObject(LIST);
      for (const granularity of ["day", "month"]) {
        const cost = await read("flexera_cost_list", { granularity, groupBy });
        expect(cost).toMatchObject(LIST);
        console.error(
          `[live sandbox] flexera: ${String(itemsOf(cost).length)} rows per ${granularity}`,
        );
      }
      expect(await read("flexera_cost_anomaly_list", { groupBy, limit: 5 })).toMatchObject(LIST);
      const recommendations = await read("flexera_recommendation_list", { limit: 1 });
      expect(recommendations).toMatchObject(LIST);
      const recommendationId = itemsOf(recommendations)[0]?.["id"];
      if (recommendationId !== undefined) {
        expect(await read("flexera_recommendation_get", { recommendationId })).toMatchObject({
          id: recommendationId,
        });
      }
      const budgets = await read("flexera_budget_list");
      expect(budgets).toMatchObject(LIST);
      const budgetId = itemsOf(budgets)[0]?.["id"];
      if (budgetId !== undefined) {
        expect(await read("flexera_budget_get", { budgetId })).toMatchObject({ id: budgetId });
        expect(await read("flexera_budget_report_get", { budgetId })).toMatchObject(LIST);
      }
    },
    LIVE_TEST_TIMEOUT_MS,
  );
});

/**
 * LIVE: creates ONE throwaway budget for next year, changes one month, checks that the other is
 * still there, and deletes it, each through the real consent flow. A recommendation's status has no
 * live test: the earlier reason could not be put back.
 */
const writes = liveSandboxGate("flexera live writes: budget create, update, delete", [
  ...CREDENTIALS,
  "FLEXERA_SANDBOX_BUDGET",
]);

describe.skipIf(!writes.enabled)(writes.title, () => {
  it(
    "creates a throwaway budget, changes a month, reads it back, and deletes it",
    async () => {
      const name = sandboxName(crypto.randomUUID());
      const year = String(new Date().getUTCFullYear() + 1);
      const yearMonths = [`${year}-01`, `${year}-02`];
      let budgetId: string | undefined;
      // The create runs inside the cleanup, which finds the budget by name when no id came back:
      // a reply this connector could not confirm may still have made one.
      await withCleanup(
        () => `Flexera budget ${budgetId ?? "(id unknown)"} (${name}) should be deleted`,
        async () => {
          const created = await write(
            `org:${writes.values["FLEXERA_ORG_ID"] ?? ""}`,
            "flexera_budget_create",
            { name, yearMonths, segments: [{ dimensionValues: [], budgetAmounts: [1, 1] }] },
          );
          const id = (created.answer as { budgetId?: unknown }).budgetId;
          expect(typeof id).toBe("string");
          budgetId = String(id);
          const updated = await write(`budget:${budgetId}`, "flexera_budget_update", {
            budgetId,
            amounts: [{ dimensionValues: [], month: `${year}-02`, amount: 2 }],
          });
          expect(updated.answer).toEqual({ ok: true, budgetId });
          expect(await read("flexera_budget_get", { budgetId })).toMatchObject({
            name,
            yearMonths,
            segments: [{ budgetAmounts: [1, 2] }],
          });
        },
        async () => {
          const found =
            budgetId ??
            itemsOf(await read("flexera_budget_list")).find((b) => b["name"] === name)?.["id"];
          if (typeof found !== "string") return;
          const deleted = await write(`budget:${found}`, "flexera_budget_delete", {
            budgetId: found,
          });
          expect(deleted.answer).toEqual({ ok: true, budgetId: found });
        },
      );
    },
    LIVE_TEST_TIMEOUT_MS,
  );
});
