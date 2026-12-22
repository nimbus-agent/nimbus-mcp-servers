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
import { registerVantageTools } from "../src/tools.ts";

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

/** The first token in a list page, or undefined when the page is empty. */
function firstToken(page: unknown): string | undefined {
  const items = (page as { items?: { token?: unknown }[] }).items ?? [];
  const token = items[0]?.token;
  return typeof token === "string" ? token : undefined;
}

/**
 * LIVE: the budget and anomaly alert reads against the account VANTAGE_API_TOKEN opens. Read only.
 * A get runs only when its list returned a token: an account with no budgets or alerts is valid.
 */
const reads = liveSandboxGate("vantage live reads: budgets and anomaly alerts", [
  "VANTAGE_API_TOKEN",
]);

describe.skipIf(!reads.enabled)(reads.title, () => {
  it(
    "lists budgets and anomaly alerts, and reads the first of each",
    () =>
      inMode("gateway", async () => {
        const tools = captureTools(registerVantageTools);
        const budgets = await tools.callJson("vantage_budget_list", { limit: 5 });
        expect(budgets).toMatchObject({ items: expect.any(Array), skipped: expect.any(Number) });
        const budgetToken = firstToken(budgets);
        if (budgetToken !== undefined) {
          expect(await tools.callJson("vantage_budget_get", { budgetToken })).toMatchObject({
            token: budgetToken,
          });
        }
        const alerts = await tools.callJson("vantage_anomaly_alert_list", { limit: 5 });
        expect(alerts).toMatchObject({ items: expect.any(Array), skipped: expect.any(Number) });
        const alertToken = firstToken(alerts);
        if (alertToken !== undefined) {
          const alert = await tools.callJson("vantage_anomaly_alert_get", { alertToken });
          expect(alert).toMatchObject({ token: alertToken });
          // The status values are what the deferred status write is waiting for.
          console.error(
            `[live sandbox] vantage: an anomaly alert's status is ${JSON.stringify((alert as { status: unknown }).status)}`,
          );
        }
      }),
    LIVE_TEST_TIMEOUT_MS,
  );
});

/**
 * LIVE: creates ONE throwaway budget in the workspace VANTAGE_SANDBOX_WORKSPACE names, renames it,
 * and deletes it, each through the real consent flow. The token needs the Write scope. The budget
 * is for a period far in the future, so it governs no real spend while it exists.
 */
const writes = liveSandboxGate("vantage live writes: budget create, update, delete", [
  "VANTAGE_API_TOKEN",
  "VANTAGE_SANDBOX_WORKSPACE",
]);

describe.skipIf(!writes.enabled)(writes.title, () => {
  const workspace = writes.values["VANTAGE_SANDBOX_WORKSPACE"] ?? "";

  it(
    "creates a throwaway budget, renames it, and deletes it",
    () =>
      inMode("standalone", async () => {
        const name = sandboxName("vantage");
        const created = await approvedStandaloneWrite(
          registerVantageTools,
          { NIMBUS_MCP_VANTAGE_WRITE_SCOPE: `workspace:${workspace}` },
          "vantage_budget_create",
          {
            name,
            workspaceToken: workspace,
            periods: [{ startDate: "2099-01-01", endDate: "2099-01-31", amount: 1 }],
          },
        );
        const token = (created.answer as { budget?: { token?: unknown } }).budget?.token;
        expect(typeof token).toBe("string");
        const budgetToken = String(token);
        const scope = { NIMBUS_MCP_VANTAGE_WRITE_SCOPE: `budget:${budgetToken}` };

        // Every assertion after the token is known runs inside the cleanup, so a failing one
        // still deletes the budget.
        await withCleanup(
          () => `Vantage budget ${budgetToken} (${name}) should be deleted`,
          async () => {
            expect(created.chain.ok).toBe(true);
            const renamed = await approvedStandaloneWrite(
              registerVantageTools,
              scope,
              "vantage_budget_update",
              { budgetToken, name: `${name}-renamed` },
            );
            expect(renamed.answer).toMatchObject({ ok: true });
            console.error(
              `[live sandbox] vantage: after a name-only update the budget holds ${JSON.stringify((renamed.answer as { budget?: { periods?: unknown } }).budget?.periods)}`,
            );
          },
          async () => {
            const deleted = await approvedStandaloneWrite(
              registerVantageTools,
              scope,
              "vantage_budget_delete",
              { budgetToken },
            );
            expect(deleted.answer).toEqual({ ok: true, budgetToken });
          },
        );
      }),
    LIVE_TEST_TIMEOUT_MS,
  );
});
