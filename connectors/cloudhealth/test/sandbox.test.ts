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
import { ASSET_TYPES } from "../src/recommendation.ts";
import { registerCloudhealthTools } from "../src/tools.ts";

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
  inMode("gateway", () => captureTools(registerCloudhealthTools).callJson(tool, args));

const write = (scope: string, tool: string, args: Record<string, unknown>) =>
  inMode("standalone", () =>
    approvedStandaloneWrite(
      registerCloudhealthTools,
      { NIMBUS_MCP_CLOUDHEALTH_WRITE_SCOPE: scope },
      tool,
      args,
    ),
  );

const itemsOf = (page: unknown): Record<string, unknown>[] =>
  (page as { items: Record<string, unknown>[] }).items;

/** LIVE: every read, against the organization the key opens. Nothing is changed. */
const reads = liveSandboxGate("cloudhealth live reads", ["CLOUDHEALTH_API_KEY"]);

describe.skipIf(!reads.enabled)(reads.title, () => {
  it(
    "reads cost, dimensions, perspectives, budgets, anomalies and rightsizing",
    async () => {
      const dimensions = itemsOf(await read("cloudhealth_cost_dimension_list", {}));
      const dimension = dimensions[0]?.["name"];
      const groupBy = dimension === undefined ? [] : [dimension];
      for (const granularity of ["daily", "monthly"]) {
        const cost = await read("cloudhealth_cost_list", { granularity, groupBy });
        expect(cost).toMatchObject({ items: expect.any(Array), skipped: 0 });
        console.error(
          `[live sandbox] cloudhealth: ${String(itemsOf(cost).length)} ${granularity} cost rows`,
        );
      }
      const perspectiveId = itemsOf(await read("cloudhealth_perspective_list", {}))[0]?.["id"];
      if (perspectiveId !== undefined) {
        expect(await read("cloudhealth_perspective_get", { perspectiveId })).toMatchObject({
          id: perspectiveId,
        });
      }
      const budgetId = itemsOf(await read("cloudhealth_budget_list", {}))[0]?.["id"];
      if (budgetId !== undefined) {
        expect(await read("cloudhealth_budget_get", { budgetId })).toMatchObject({ id: budgetId });
      }
      const anomalies = await read("cloudhealth_cost_anomaly_list", { limit: 5 });
      const anomalyId = itemsOf(anomalies)[0]?.["id"];
      if (anomalyId !== undefined) {
        expect(await read("cloudhealth_cost_anomaly_get", { anomalyId })).toMatchObject({
          id: anomalyId,
        });
      }
      for (const assetType of ASSET_TYPES) {
        expect(
          await read("cloudhealth_recommendation_list", { assetType, limit: 1 }),
        ).toMatchObject({ items: expect.any(Array), skipped: 0 });
      }
    },
    LIVE_TEST_TIMEOUT_MS,
  );
});

/**
 * LIVE: creates ONE throwaway budget for next year in the cloud CLOUDHEALTH_SANDBOX_CLOUD names,
 * changes one month, checks that the others are still there (CloudHealth does not say whether an
 * update merges or replaces them), and deletes it, each through the real consent flow. Anomaly
 * feedback has no live test: it cannot be taken back.
 */
const writes = liveSandboxGate("cloudhealth live writes: budget create, update, delete", [
  "CLOUDHEALTH_API_KEY",
  "CLOUDHEALTH_SANDBOX_CLOUD",
]);

describe.skipIf(!writes.enabled)(writes.title, () => {
  it(
    "creates a throwaway budget, changes a month, reads it back, and deletes it",
    async () => {
      const name = sandboxName(crypto.randomUUID());
      const cloud = writes.values["CLOUDHEALTH_SANDBOX_CLOUD"] ?? "";
      const year = String(new Date().getUTCFullYear() + 1);
      const months = Array.from(
        { length: 12 },
        (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`,
      );
      let budgetId: string | undefined;
      // The create runs inside the cleanup, which finds the budget by name when no id came back:
      // a reply this connector could not confirm may still have made one.
      await withCleanup(
        () => `CloudHealth budget ${budgetId ?? "(id unknown)"} (${name}) should be deleted`,
        async () => {
          const created = await write(`cloud:${cloud}`, "cloudhealth_budget_create", {
            name,
            cloud,
            fiscalStart: `${year}-01`,
            entries: months.map((month) => ({ month, amount: 1 })),
          });
          const id = (created.answer as { budget?: { id?: unknown } }).budget?.id;
          expect(typeof id).toBe("string");
          budgetId = String(id);
          const updated = await write(`budget:${budgetId}`, "cloudhealth_budget_update", {
            budgetId,
            entries: [{ month: `${year}-02`, amount: 2 }],
          });
          expect(updated.answer).toMatchObject({ ok: true });
          const budget = (await read("cloudhealth_budget_get", { budgetId })) as {
            entries: { month: string; amount: number }[];
          };
          const stored = new Map(budget.entries.map((e) => [e.month, e.amount]));
          expect(budget.entries).toHaveLength(12);
          expect(months.map((month) => stored.get(month))).toEqual(
            months.map((month) => (month.endsWith("-02") ? 2 : 1)),
          );
        },
        async () => {
          const found =
            budgetId ??
            itemsOf(await read("cloudhealth_budget_list", {})).find((b) => b["name"] === name)?.[
              "id"
            ];
          if (typeof found !== "string") return;
          const deleted = await write(`budget:${found}`, "cloudhealth_budget_delete", {
            budgetId: found,
          });
          expect(deleted.answer).toEqual({ ok: true, budgetId: found });
        },
      );
    },
    LIVE_TEST_TIMEOUT_MS,
  );
});
