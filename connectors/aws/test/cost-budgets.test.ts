/** The AWS Budgets tools: reads, writes and the standalone gate on the writes. */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  refusalSaying,
  type SpawnStub,
  stubSpawn,
  stubSpawnScript,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerAwsTools } from "../src/tools.ts";
import { fileArg, scratchDirs } from "./cost-tools-fixtures.ts";

let tools: CapturedTools;
let spawn: SpawnStub | undefined;

function cli(reply: Parameters<typeof stubSpawn>[0]): SpawnStub {
  spawn?.restore();
  spawn = stubSpawn(reply);
  return spawn;
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerAwsTools);
});

afterEach(() => {
  spawn?.restore();
  spawn = undefined;
  resetConnectorModeForTests();
});

/** Answer `sts get-caller-identity` with an account, and every other command with `reply`. */
function cliWithAccount(
  reply: (command: readonly string[]) => {
    stdout?: string;
    stderr?: string;
    exitCode?: number;
  },
): SpawnStub {
  spawn?.restore();
  spawn = stubSpawnScript((command) =>
    command[1] === "sts" ? { stdout: JSON.stringify({ Account: "123456789012" }) } : reply(command),
  );
  return spawn;
}

const BUDGET = {
  BudgetName: "monthly-total",
  BudgetType: "COST",
  TimeUnit: "MONTHLY",
  BudgetLimit: { Amount: "1000", Unit: "USD" },
};

describe("the budget reads", () => {
  it("aws_budget_list names the caller's account and pages with --max-items", async () => {
    const stub = cliWithAccount(() => ({
      stdout: JSON.stringify({ Budgets: [BUDGET, { BudgetName: "" }], NextToken: "b2" }),
    }));
    const out = await withEnv({ AWS_ACCOUNT_ID: undefined }, () =>
      tools.callJson("aws_budget_list", { limit: 20, cursor: "b1" }),
    );
    expect(stub.calls.map((c) => c.command)).toEqual([
      ["aws", "sts", "get-caller-identity", "--output", "json"],
      [
        "aws",
        "budgets",
        "describe-budgets",
        "--account-id",
        "123456789012",
        "--no-paginate",
        "--max-results",
        "20",
        "--next-token",
        "b1",
        "--output",
        "json",
      ],
    ]);
    expect(out).toMatchObject({
      items: [{ name: "monthly-total", limit: 1000, currency: "USD" }],
      nextCursor: "b2",
      skipped: 1,
    });
  });

  it("aws_budget_get reads one budget; a NotFoundException is 'budget not found'", async () => {
    cliWithAccount(() => ({ stdout: JSON.stringify({ Budget: BUDGET }) }));
    expect(
      await withEnv({ AWS_ACCOUNT_ID: "123456789012" }, () =>
        tools.callJson("aws_budget_get", { name: "monthly-total" }),
      ),
    ).toMatchObject({ name: "monthly-total", period: "MONTHLY" });
    const stub = cliWithAccount(() => ({
      exitCode: 254,
      stderr: "An error occurred (NotFoundException) when calling the DescribeBudget operation",
    }));
    await expect(
      withEnv({ AWS_ACCOUNT_ID: "123456789012" }, () =>
        tools.call("aws_budget_get", { name: "gone" }),
      ),
    ).rejects.toThrow("budget not found");
    expect(stub.calls[0]?.command).toEqual([
      "aws",
      "budgets",
      "describe-budget",
      "--account-id",
      "123456789012",
      "--budget-name",
      "gone",
      "--show-filter-expression",
      "--output",
      "json",
    ]);
  });

  it("aws_budget_get refuses a name AWS would refuse, before any spawn", async () => {
    const stub = cliWithAccount(() => ({ stdout: "{}" }));
    await expect(tools.call("aws_budget_get", { name: "a:b" })).rejects.toThrow(
      "a budget name may not hold",
    );
    expect(stub.calls).toHaveLength(0);
  });
});

describe("the budget writes", () => {
  const ACCOUNT = { AWS_ACCOUNT_ID: "123456789012" };

  it("aws_budget_create sends the budget and its alerts as files", async () => {
    let budget: unknown;
    let notifications: unknown;
    const stub = cli({
      stdout: "",
      onSpawn: (c) => {
        budget = fileArg(c, "--budget");
        notifications = fileArg(c, "--notifications-with-subscribers");
      },
    });
    const out = await withEnv(ACCOUNT, () =>
      tools.callJson("aws_budget_create", {
        name: "team-web",
        amount: 250,
        currency: "USD",
        alerts: [{ type: "ACTUAL", thresholdPercent: 80, emails: ["ops@example.com"] }],
      }),
    );
    const command = stub.calls[0]?.command ?? [];
    expect(command.slice(0, 5)).toEqual([
      "aws",
      "budgets",
      "create-budget",
      "--account-id",
      "123456789012",
    ]);
    expect(budget).toEqual({
      BudgetName: "team-web",
      BudgetType: "COST",
      TimeUnit: "MONTHLY",
      BudgetLimit: { Amount: "250", Unit: "USD" },
    });
    expect(notifications).toMatchObject([
      { Notification: { NotificationType: "ACTUAL", Threshold: 80 } },
    ]);
    expect(out).toEqual({ ok: true, name: "team-web" });
    expect(scratchDirs()).toEqual([]);
  });

  it("aws_budget_create needs a currency and a plain amount; it never assumes USD", async () => {
    const stub = cli({ stdout: "" });
    await expect(
      withEnv(ACCOUNT, () => tools.call("aws_budget_create", { name: "b", amount: 10 })),
    ).rejects.toThrow();
    await expect(
      withEnv(ACCOUNT, () =>
        tools.call("aws_budget_create", { name: "b", amount: 1e-9, currency: "USD" }),
      ),
    ).rejects.toThrow("a plain amount");
    expect(stub.calls).toHaveLength(0);
  });

  it.each([
    ["file://x", 'must not start with "file://"'],
    ["-x", 'must not start with "-"'],
    ["a:b", "a budget name may not hold"],
    ["a\\b", "a budget name may not hold"],
  ])("refuses the budget name %s before any spawn", async (name, refusal) => {
    const stub = cli({ stdout: "" });
    await expect(tools.call("aws_budget_delete", { name })).rejects.toThrow(refusalSaying(refusal));
    expect(stub.calls).toHaveLength(0);
  });

  it("aws_budget_create leaves no scratch directory when the CLI fails", async () => {
    cli({ exitCode: 255, stderr: "An error occurred (DuplicateRecordException)" });
    await expect(
      withEnv(ACCOUNT, () =>
        tools.call("aws_budget_create", { name: "b", amount: 1, currency: "USD" }),
      ),
    ).rejects.toThrow("DuplicateRecordException");
    expect(scratchDirs()).toEqual([]);
  });

  it("aws_budget_update reads the budget and sends it back whole with the change", async () => {
    let sent: unknown;
    const stub = cliWithAccount((c) => {
      if (c[2] === "describe-budget") return { stdout: JSON.stringify({ Budget: BUDGET }) };
      sent = fileArg(c, "--new-budget");
      return { stdout: "" };
    });
    await withEnv(ACCOUNT, () =>
      tools.callJson("aws_budget_update", { name: "monthly-total", amount: 1200 }),
    );
    expect(stub.calls.map((c) => c.command[2])).toEqual(["describe-budget", "update-budget"]);
    expect(sent).toEqual({ ...BUDGET, BudgetLimit: { Amount: "1200", Unit: "USD" } });
    await expect(
      withEnv(ACCOUNT, () => tools.call("aws_budget_update", { name: "monthly-total" })),
    ).rejects.toThrow("amount or timeUnit");
  });

  it("aws_budget_delete names the budget", async () => {
    const stub = cli({ stdout: "" });
    await withEnv(ACCOUNT, () => tools.callJson("aws_budget_delete", { name: "old" }));
    expect(stub.calls[0]?.command).toEqual([
      "aws",
      "budgets",
      "delete-budget",
      "--account-id",
      "123456789012",
      "--budget-name",
      "old",
    ]);
  });
});

describe("the budget writes are gated (standalone mode)", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  it("aws_budget_delete runs once approved and in scope, recording the budget it deleted", async () => {
    cliWithAccount((c) =>
      c[2] === "describe-budget" ? { stdout: JSON.stringify({ Budget: BUDGET }) } : { stdout: "" },
    );
    const run = await withEnv({ AWS_ACCOUNT_ID: "123456789012" }, () =>
      approvedStandaloneWrite(
        registerAwsTools,
        { NIMBUS_MCP_AWS_WRITE_SCOPE: "budget:monthly-total" },
        "aws_budget_delete",
        { name: "monthly-total" },
      ),
    );
    expect(run.answer).toEqual({ ok: true, name: "monthly-total" });
    expect(run.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual(BUDGET);
    expect(run.chain.ok).toBe(true);
  });

  it("a budget outside the write scope is refused without running aws", async () => {
    const stub = cliWithAccount(() => ({ stdout: "" }));
    const run = await withEnv({ AWS_ACCOUNT_ID: "123456789012" }, () =>
      approvedStandaloneWrite(
        registerAwsTools,
        { NIMBUS_MCP_AWS_WRITE_SCOPE: "budget:other" },
        "aws_budget_create",
        { name: "team-web", amount: 5, currency: "USD" },
      ),
    );
    expect(run.answer).toMatchObject({ ok: false, error: expect.stringContaining("out of scope") });
    expect(stub.calls).toHaveLength(0);
  });

  it("a client that cannot prompt is not offered the budget writes", () => {
    const { tools: listed } = captureStandaloneTools(registerAwsTools, { elicitation: false });
    expect(listed.names()).toContain("aws_budget_list");
    for (const tool of ["aws_budget_create", "aws_budget_update", "aws_budget_delete"]) {
      expect(listed.names()).not.toContain(tool);
    }
  });
});

describe("the review fixes", () => {
  it.each([
    ["aws_cost_anomaly_list", "Anomalies"],
    ["aws_cost_anomaly_monitor_list", "AnomalyMonitors"],
    ["aws_cost_anomaly_subscription_list", "AnomalySubscriptions"],
    ["aws_cost_allocation_tag_list", "CostAllocationTags"],
  ])("%s makes exactly one CLI request (--no-paginate), of limit items", async (tool, key) => {
    const stub = cli({ stdout: JSON.stringify({ [key]: [] }) });
    await tools.callJson(tool, { limit: 20 });
    const argv = stub.calls[0]?.command ?? [];
    expect(stub.calls).toHaveLength(1);
    expect(argv).toContain("--no-paginate");
    expect(argv[argv.indexOf("--max-results") + 1]).toBe("20");
    for (const flag of ["--page-size", "--max-items", "--starting-token"]) {
      expect(argv).not.toContain(flag);
    }
  });

  it.each([
    ["aws_cost_anomaly_list", "Anomalies", "--next-page-token", "NextPageToken"],
    ["aws_cost_anomaly_monitor_list", "AnomalyMonitors", "--next-page-token", "NextPageToken"],
    [
      "aws_cost_anomaly_subscription_list",
      "AnomalySubscriptions",
      "--next-page-token",
      "NextPageToken",
    ],
    ["aws_cost_allocation_tag_list", "CostAllocationTags", "--next-token", "NextToken"],
    ["aws_cost_recommendation_list", "items", "--next-token", "nextToken"],
  ])("%s reads the service's own page token and sends it back", async (tool, key, flag, token) => {
    const stub = cli({ stdout: JSON.stringify({ [key]: [], [token]: "page-2" }) });
    const out = await tools.callJson(tool, { cursor: "page-1" });
    const argv = stub.calls[0]?.command ?? [];
    expect(argv[argv.indexOf(flag) + 1]).toBe("page-1");
    expect(out).toMatchObject({ nextCursor: "page-2" });
  });

  it("aws_budget_update keeps a FilterExpression, which describe-budget returns only when asked", async () => {
    const expression = { Dimensions: { Key: "SERVICE", Values: ["Amazon EC2"] } };
    let sent: unknown;
    cliWithAccount((c) => {
      if (c[2] === "describe-budget") {
        const shown = c.includes("--show-filter-expression");
        return {
          stdout: JSON.stringify({
            Budget: shown ? { ...BUDGET, FilterExpression: expression } : BUDGET,
          }),
        };
      }
      sent = fileArg(c, "--new-budget");
      return { stdout: "" };
    });
    await withEnv({ AWS_ACCOUNT_ID: "123456789012" }, () =>
      tools.callJson("aws_budget_update", { name: "monthly-total", amount: 5 }),
    );
    expect(sent).toMatchObject({ FilterExpression: expression });
  });

  it("the subscription create says a threshold pair must both be met", () => {
    const text = tools.get("aws_cost_anomaly_subscription_create").description ?? "";
    expect(text).not.toContain("and/or");
    expect(text).toContain("both");
  });

  it("aws_budget_get does not claim to be the writes' recorded before-state", () => {
    expect(tools.get("aws_budget_get").description ?? "").not.toContain("before-state");
  });
});
