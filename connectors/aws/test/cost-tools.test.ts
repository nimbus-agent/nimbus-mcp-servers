import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  type CapturedTools,
  captureTools,
  type SpawnStub,
  stubSpawn,
  stubSpawnScript,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerAwsTools } from "../src/tools.ts";

let tools: CapturedTools;
let spawn: SpawnStub | undefined;

function cli(reply: Parameters<typeof stubSpawn>[0]): SpawnStub {
  spawn?.restore();
  spawn = stubSpawn(reply);
  return spawn;
}

/** The scratch directories the cost tools leave in the temp dir: there must be none. */
function scratchDirs(): string[] {
  return readdirSync(tmpdir()).filter((n) => n.startsWith("nimbus-aws-cost-"));
}

/** The file a `file://` argument names, read while the CLI would be reading it. */
function fileArg(command: readonly string[], flag: string): unknown {
  const at = command.indexOf(flag);
  const url = command[at + 1] ?? "";
  expect(url.startsWith("file://")).toBe(true);
  return JSON.parse(readFileSync(url.slice("file://".length), "utf8")) as unknown;
}

const DAY_MS = 86_400_000;
const SINCE = Date.UTC(2026, 11, 1);
const UNTIL = Date.UTC(2026, 11, 3);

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

describe("aws_cost_list", () => {
  const REPLY = JSON.stringify({
    ResultsByTime: [
      {
        TimePeriod: { Start: "2026-12-01", End: "2026-12-02" },
        Total: {},
        Groups: [
          { Keys: ["Amazon EC2"], Metrics: { UnblendedCost: { Amount: "4", Unit: "USD" } } },
        ],
        Estimated: false,
      },
    ],
    NextPageToken: "next-1",
  });

  it("sends one get-cost-and-usage to us-east-1, with the group-by and filter as files", async () => {
    let groupBy: unknown;
    let filter: unknown;
    const stub = cli({
      stdout: REPLY,
      onSpawn: (c) => {
        groupBy = fileArg(c, "--group-by");
        filter = fileArg(c, "--filter");
      },
    });
    const out = await tools.callJson("aws_cost_list", {
      sinceMs: SINCE,
      untilMs: UNTIL,
      groupBy: [{ type: "DIMENSION", key: "SERVICE" }],
      services: ["Amazon EC2"],
    });
    expect(stub.calls).toHaveLength(1);
    const command = stub.calls[0]?.command ?? [];
    expect(command.slice(0, 11)).toEqual([
      "aws",
      "ce",
      "get-cost-and-usage",
      "--region",
      "us-east-1",
      "--time-period",
      "Start=2026-12-01,End=2026-12-03",
      "--granularity",
      "DAILY",
      "--metrics",
      "UnblendedCost",
    ]);
    expect(command.slice(-2)).toEqual(["--output", "json"]);
    expect(groupBy).toEqual([{ Type: "DIMENSION", Key: "SERVICE" }]);
    expect(filter).toEqual({
      Dimensions: { Key: "SERVICE", Values: ["Amazon EC2"], MatchOptions: ["EQUALS"] },
    });
    expect(out).toMatchObject({
      items: [
        { date: "2026-12-01", amount: 4, groups: [{ name: "SERVICE", value: "Amazon EC2" }] },
      ],
      nextCursor: "next-1",
      skipped: 0,
    });
    expect(scratchDirs()).toEqual([]);
  });

  it("never pages on its own: one request even when the reply has a next page", async () => {
    const stub = cli({ stdout: REPLY });
    await tools.callJson("aws_cost_list", { sinceMs: SINCE, untilMs: UNTIL, cursor: "next-0" });
    expect(stub.calls).toHaveLength(1);
    const command = stub.calls[0]?.command ?? [];
    expect(command.slice(command.indexOf("--next-page-token"), -2)).toEqual([
      "--next-page-token",
      "next-0",
    ]);
    expect(command).not.toContain("--group-by");
  });

  it("refuses three group-bys, a reversed window and a window over 400 days, before any spawn", async () => {
    const stub = cli({ stdout: REPLY });
    const three = Array.from({ length: 3 }, () => ({ type: "DIMENSION", key: "SERVICE" }));
    await expect(tools.call("aws_cost_list", { groupBy: three })).rejects.toThrow();
    await expect(tools.call("aws_cost_list", { sinceMs: UNTIL, untilMs: SINCE })).rejects.toThrow(
      "untilMs must be after sinceMs",
    );
    await expect(
      tools.call("aws_cost_list", { sinceMs: UNTIL - 401 * DAY_MS, untilMs: UNTIL }),
    ).rejects.toThrow("may not exceed 400 days");
    expect(stub.calls).toHaveLength(0);
  });

  it("removes its scratch directory when the CLI fails", async () => {
    cli({ exitCode: 254, stderr: "An error occurred (AccessDeniedException)" });
    await expect(
      tools.call("aws_cost_list", { services: ["Amazon EC2"], sinceMs: SINCE, untilMs: UNTIL }),
    ).rejects.toThrow("AccessDeniedException");
    expect(scratchDirs()).toEqual([]);
    expect(existsSync(tmpdir())).toBe(true);
  });
});

describe("the anomaly reads", () => {
  it("aws_cost_anomaly_list sends one get-anomalies over the window, with --max-items and the cursor", async () => {
    const stub = cli({
      stdout: JSON.stringify({ Anomalies: [{ AnomalyId: "a-1" }], NextToken: "t2" }),
    });
    const out = await tools.callJson("aws_cost_anomaly_list", {
      sinceMs: SINCE,
      untilMs: UNTIL,
      feedback: "NO",
      monitorArn: "arn:aws:ce::123456789012:anomalymonitor/m-1",
      cursor: "t1",
    });
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.command).toEqual([
      "aws",
      "ce",
      "get-anomalies",
      "--region",
      "us-east-1",
      "--date-interval",
      "StartDate=2026-12-01,EndDate=2026-12-03",
      "--max-items",
      "50",
      "--monitor-arn",
      "arn:aws:ce::123456789012:anomalymonitor/m-1",
      "--feedback",
      "NO",
      "--starting-token",
      "t1",
      "--output",
      "json",
    ]);
    expect(out).toMatchObject({ items: [{ id: "a-1" }], nextCursor: "t2", skipped: 0 });
  });

  it("aws_cost_anomaly_list refuses a window over the 90 days AWS keeps", async () => {
    const stub = cli({ stdout: "{}" });
    await expect(
      tools.call("aws_cost_anomaly_list", { sinceMs: UNTIL - 91 * DAY_MS, untilMs: UNTIL }),
    ).rejects.toThrow("may not exceed 90 days");
    expect(stub.calls).toHaveLength(0);
  });

  it("aws_cost_anomaly_monitor_list and aws_cost_anomaly_subscription_list page with --max-items", async () => {
    const stub = cli({
      stdout: JSON.stringify({
        AnomalyMonitors: [{ MonitorArn: "arn:m" }],
        AnomalySubscriptions: [{ SubscriptionArn: "arn:s" }],
      }),
    });
    expect(await tools.callJson("aws_cost_anomaly_monitor_list", { limit: 10 })).toMatchObject({
      items: [{ arn: "arn:m" }],
      nextCursor: null,
    });
    expect(
      await tools.callJson("aws_cost_anomaly_subscription_list", {
        monitorArn: "arn:aws:ce::123456789012:anomalymonitor/m-1",
      }),
    ).toMatchObject({ items: [{ arn: "arn:s" }] });
    expect(stub.calls.map((c) => c.command)).toEqual([
      [
        "aws",
        "ce",
        "get-anomaly-monitors",
        "--region",
        "us-east-1",
        "--max-items",
        "10",
        "--output",
        "json",
      ],
      [
        "aws",
        "ce",
        "get-anomaly-subscriptions",
        "--region",
        "us-east-1",
        "--max-items",
        "50",
        "--monitor-arn",
        "arn:aws:ce::123456789012:anomalymonitor/m-1",
        "--output",
        "json",
      ],
    ]);
  });

  it("refuses a monitor ARN that is not one", async () => {
    const stub = cli({ stdout: "{}" });
    await expect(
      tools.call("aws_cost_anomaly_subscription_list", { monitorArn: "file:///etc/passwd" }),
    ).rejects.toThrow("not an anomaly monitor ARN");
    expect(stub.calls).toHaveLength(0);
  });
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
        "--max-items",
        "20",
        "--starting-token",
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

describe("Cost Optimization Hub and cost-allocation tags", () => {
  it("aws_cost_recommendation_list sends the filter as a file to us-east-1", async () => {
    let filter: unknown;
    const stub = cli({
      stdout: JSON.stringify({
        items: [{ recommendationId: "r-1", estimatedMonthlySavings: 3, currencyCode: "USD" }],
        NextToken: "n2",
      }),
      onSpawn: (c) => {
        filter = fileArg(c, "--filter");
      },
    });
    const out = await tools.callJson("aws_cost_recommendation_list", {
      actionTypes: ["Rightsize", "Stop"],
      accountIds: ["123456789012"],
      limit: 5,
    });
    const command = stub.calls[0]?.command ?? [];
    expect(command.slice(0, 5)).toEqual([
      "aws",
      "cost-optimization-hub",
      "list-recommendations",
      "--region",
      "us-east-1",
    ]);
    expect(command.slice(5, 7)).toEqual(["--max-items", "5"]);
    expect(filter).toEqual({ actionTypes: ["Rightsize", "Stop"], accountIds: ["123456789012"] });
    expect(out).toMatchObject({
      items: [{ id: "r-1", saving: { amount: 3, period: "month", currency: "USD" } }],
      nextCursor: "n2",
    });
    expect(scratchDirs()).toEqual([]);
  });

  it("aws_cost_recommendation_list with no filter sends none; an unknown action is refused", async () => {
    const stub = cli({ stdout: JSON.stringify({ items: [] }) });
    await tools.callJson("aws_cost_recommendation_list", {});
    expect(stub.calls[0]?.command).not.toContain("--filter");
    await expect(
      tools.call("aws_cost_recommendation_list", { actionTypes: ["Explode"] }),
    ).rejects.toThrow();
    expect(stub.calls).toHaveLength(1);
  });

  it("says to opt in when Cost Optimization Hub is not enabled", async () => {
    cli({
      exitCode: 254,
      stderr:
        "An error occurred (AccessDeniedException): The account is not enrolled in Cost Optimization Hub",
    });
    await expect(tools.call("aws_cost_recommendation_list", {})).rejects.toThrow(
      "Cost Optimization Hub is not enabled for this account",
    );
  });

  it("aws_cost_allocation_tag_list narrows by status and type", async () => {
    const stub = cli({
      stdout: JSON.stringify({ CostAllocationTags: [{ TagKey: "team", Status: "Active" }] }),
    });
    expect(
      await tools.callJson("aws_cost_allocation_tag_list", {
        status: "Active",
        type: "UserDefined",
      }),
    ).toMatchObject({ items: [{ key: "team", status: "Active" }], nextCursor: null });
    expect(stub.calls[0]?.command).toEqual([
      "aws",
      "ce",
      "list-cost-allocation-tags",
      "--region",
      "us-east-1",
      "--max-items",
      "50",
      "--status",
      "Active",
      "--type",
      "UserDefined",
      "--output",
      "json",
    ]);
  });
});
