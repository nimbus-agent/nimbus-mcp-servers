import { describe, expect, it } from "bun:test";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runSandboxContractTests } from "@nimbus-dev/sdk/testing";
import { captureTools } from "../../../scripts/connector-tool-harness.ts";
import { LIVE_TEST_TIMEOUT_MS, liveSandboxGate } from "../../../scripts/sandbox-live-env.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerGcpTools } from "../src/tools.ts";

const manifestPath = resolve(fileURLToPath(import.meta.url), "../../nimbus.extension.json");

describe.skipIf(!process.env["NIMBUS_TEST_HARNESS"])("sandbox contract", () => {
  it("respects declared permissions", async () => {
    await expect(runSandboxContractTests(manifestPath)).resolves.toBeUndefined();
  });
});

/**
 * LIVE: the five cost reads, signed in as the connector signs in (the key file
 * GOOGLE_APPLICATION_CREDENTIALS names, else `gcloud`). Nothing is written. The spend query is
 * capped at 1 GiB, so it costs at most about a cent. A budget and a recommendation are read back
 * only when there is one. Runs only under `bun run test:sandbox` with the three variables set.
 */
const live = liveSandboxGate("gcp live cost reads", [
  "GCP_SANDBOX_PROJECT",
  "GCP_SANDBOX_BILLING_ACCOUNT",
  "GCP_SANDBOX_EXPORT_TABLE",
]);

describe.skipIf(!live.enabled)(live.title, () => {
  const project = live.values["GCP_SANDBOX_PROJECT"] ?? "";
  const account = live.values["GCP_SANDBOX_BILLING_ACCOUNT"] ?? "";
  const table = live.values["GCP_SANDBOX_EXPORT_TABLE"] ?? "";
  const day = 24 * 60 * 60 * 1000;

  /** The live reads in gateway mode, where a read needs no prompt. */
  async function reads(
    body: (
      call: (tool: string, args: Record<string, unknown>) => Promise<unknown>,
    ) => Promise<void>,
  ) {
    resetConnectorModeForTests();
    setConnectorMode("gateway");
    try {
      const tools = captureTools(registerGcpTools);
      await body((tool, args) => tools.callJson(tool, args));
    } finally {
      resetConnectorModeForTests();
    }
  }

  it(
    "reads a week of daily spend by service, capped at 1 GiB",
    async () => {
      await reads(async (call) => {
        const spend = (await call("gcp_cost_list", {
          exportTable: table,
          jobProjectId: project,
          sinceMs: Date.now() - 7 * day,
          untilMs: Date.now() - day,
          groupBy: ["service"],
          maxBytesBilled: 1024 ** 3,
        })) as { items: unknown[]; skipped: number; pending?: boolean };
        expect(Array.isArray(spend.items)).toBe(true);
        expect(spend.skipped).toBe(0);
      });
    },
    LIVE_TEST_TIMEOUT_MS,
  );

  it(
    "reads the budgets and one of them",
    async () => {
      await reads(async (call) => {
        const budgets = (await call("gcp_budget_list", { billingAccountId: account })) as {
          items: { name: string }[];
        };
        expect(Array.isArray(budgets.items)).toBe(true);
        const first = budgets.items[0];
        if (first !== undefined) {
          const one = (await call("gcp_budget_get", { budget: first.name })) as { name: string };
          expect(one.name).toBe(first.name);
        }
      });
    },
    LIVE_TEST_TIMEOUT_MS,
  );

  it(
    "reads the idle VM recommendations of the project and one of them",
    async () => {
      await reads(async (call) => {
        const recs = (await call("gcp_cost_recommendation_list", {
          parent: `projects/${project}`,
          location: "global",
          recommender: "google.compute.IdleResourceRecommender",
        })) as { items: { id: string }[] };
        expect(Array.isArray(recs.items)).toBe(true);
        const first = recs.items[0];
        if (first !== undefined) {
          const one = (await call("gcp_recommendation_get", { recommendation: first.id })) as {
            id: string;
          };
          expect(one.id).toBe(first.id);
        }
      });
    },
    LIVE_TEST_TIMEOUT_MS,
  );
});
