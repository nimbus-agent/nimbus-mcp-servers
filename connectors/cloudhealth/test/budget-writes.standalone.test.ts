import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { captureStandaloneTools } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerCloudhealthTools } from "../src/tools.ts";
import { CREATE, OTHER_ID, restoreFetch, SCOPE_ENV, serve, standalone } from "./budget-fixtures.ts";
import { BUDGET_ID } from "./fixtures.ts";

const WRITES = [
  "cloudhealth_budget_create",
  "cloudhealth_budget_update",
  "cloudhealth_budget_delete",
  "cloudhealth_cost_anomaly_feedback_update",
];

describe("standalone", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  afterEach(() => {
    resetConnectorModeForTests();
    restoreFetch();
  });

  it("lists the writes only to a client that can be asked", () => {
    const names = (elicitation: boolean) =>
      captureStandaloneTools((server: never) => registerCloudhealthTools(server), {
        elicitation,
      }).tools.names();
    expect(names(false).some((n) => WRITES.includes(n))).toBe(false);
    expect(WRITES.every((n) => names(true).includes(n))).toBe(true);
  });

  it.each<[string, Record<string, unknown>, string, string]>([
    ["cloudhealth_budget_create", CREATE, "cloud:AZURE", "cloud:AWS"],
    [
      "cloudhealth_budget_update",
      { budgetId: BUDGET_ID, name: "New" },
      `budget:${OTHER_ID}`,
      `budget:${BUDGET_ID}`,
    ],
    [
      "cloudhealth_budget_delete",
      { budgetId: BUDGET_ID },
      `budget:${OTHER_ID}`,
      `budget:${BUDGET_ID}`,
    ],
  ])("keeps %s to its scope", async (tool, args, outside, inside) => {
    const stub = serve();
    expect((await standalone(outside, tool, args)).answer).toEqual({
      ok: false,
      error: `out of scope: ${inside} is not in ${SCOPE_ENV}`,
    });
    expect(stub.calls).toHaveLength(0);
    expect((await standalone(inside, tool, args)).answer).toMatchObject({ ok: true });
  });

  it("refuses an empty update before asking anyone", async () => {
    const run = await standalone(`budget:${BUDGET_ID}`, "cloudhealth_budget_update", {
      budgetId: BUDGET_ID,
    });
    expect(run.answer).toMatchObject({ ok: false });
    expect(run.audit.some((e) => e.outcome === "executed")).toBe(false);
  });

  it("records the budget before a delete, and not who made it", async () => {
    serve();
    const run = await standalone(`budget:${BUDGET_ID}`, "cloudhealth_budget_delete", {
      budgetId: BUDGET_ID,
    });
    const recorded = JSON.stringify(run);
    expect(recorded).toContain("1000.5");
    expect(recorded).not.toContain("jane.doe");
  });
});
