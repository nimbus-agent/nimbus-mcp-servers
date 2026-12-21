import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
      stdout: JSON.stringify({ Anomalies: [{ AnomalyId: "a-1" }], NextPageToken: "t2" }),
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
      "--monitor-arn",
      "arn:aws:ce::123456789012:anomalymonitor/m-1",
      "--feedback",
      "NO",
      "--no-paginate",
      "--max-results",
      "50",
      "--next-page-token",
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
        "--no-paginate",
        "--max-results",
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
        "--monitor-arn",
        "arn:aws:ce::123456789012:anomalymonitor/m-1",
        "--no-paginate",
        "--max-results",
        "50",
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

describe("Cost Optimization Hub and cost-allocation tags", () => {
  it("aws_cost_recommendation_list sends the filter as a file to us-east-1", async () => {
    let filter: unknown;
    const stub = cli({
      stdout: JSON.stringify({
        items: [{ recommendationId: "r-1", estimatedMonthlySavings: 3, currencyCode: "USD" }],
        nextToken: "n2",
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
    expect(command.slice(5, 8)).toEqual(["--no-paginate", "--max-results", "5"]);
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
      "--no-paginate",
      "--max-results",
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

const MONITOR_ARN = "arn:aws:ce::123456789012:anomalymonitor/m-1";
const SUBSCRIPTION_ARN = "arn:aws:ce::123456789012:anomalysubscription/s-1";
const SNS = "arn:aws:sns:us-east-1:123456789012:cost-alerts";

describe("the anomaly writes", () => {
  it("aws_cost_anomaly_monitor_create sends the monitor as a file and returns its ARN", async () => {
    let monitor: unknown;
    const stub = cli({
      stdout: JSON.stringify({ MonitorArn: MONITOR_ARN }),
      onSpawn: (c) => {
        monitor = fileArg(c, "--anomaly-monitor");
      },
    });
    const out = await tools.callJson("aws_cost_anomaly_monitor_create", {
      name: "by-team",
      dimension: "TAG",
      key: "team",
    });
    expect(stub.calls[0]?.command.slice(0, 6)).toEqual([
      "aws",
      "ce",
      "create-anomaly-monitor",
      "--region",
      "us-east-1",
      "--anomaly-monitor",
    ]);
    expect(monitor).toEqual({
      MonitorName: "by-team",
      MonitorType: "DIMENSIONAL",
      MonitorDimension: "TAG",
      MonitorSpecification: { Tags: { Key: "team" } },
    });
    expect(out).toEqual({ ok: true, monitorArn: MONITOR_ARN });
  });

  it("aws_cost_anomaly_monitor_create refuses a tag monitor without a key, before any spawn", async () => {
    const stub = cli({ stdout: "{}" });
    await expect(
      tools.call("aws_cost_anomaly_monitor_create", { name: "x", dimension: "TAG" }),
    ).rejects.toThrow("needs a key");
    expect(stub.calls).toHaveLength(0);
  });

  it("aws_cost_anomaly_monitor_update renames; _delete names the monitor", async () => {
    const stub = cli({ stdout: JSON.stringify({ MonitorArn: MONITOR_ARN }) });
    await tools.callJson("aws_cost_anomaly_monitor_update", {
      monitorArn: MONITOR_ARN,
      name: "n2",
    });
    await tools.callJson("aws_cost_anomaly_monitor_delete", { monitorArn: MONITOR_ARN });
    expect(stub.calls.map((c) => c.command)).toEqual([
      [
        "aws",
        "ce",
        "update-anomaly-monitor",
        "--region",
        "us-east-1",
        "--monitor-arn",
        MONITOR_ARN,
        "--monitor-name",
        "n2",
        "--output",
        "json",
      ],
      [
        "aws",
        "ce",
        "delete-anomaly-monitor",
        "--region",
        "us-east-1",
        "--monitor-arn",
        MONITOR_ARN,
      ],
    ]);
  });

  it("aws_cost_anomaly_subscription_create sends the subscription as a file", async () => {
    let subscription: unknown;
    cli({
      stdout: JSON.stringify({ SubscriptionArn: SUBSCRIPTION_ARN }),
      onSpawn: (c) => {
        subscription = fileArg(c, "--anomaly-subscription");
      },
    });
    const out = await tools.callJson("aws_cost_anomaly_subscription_create", {
      name: "now",
      monitorArns: [MONITOR_ARN],
      frequency: "IMMEDIATE",
      snsTopicArn: SNS,
      thresholdPercent: 20,
    });
    expect(subscription).toMatchObject({
      Frequency: "IMMEDIATE",
      Subscribers: [{ Address: SNS, Type: "SNS" }],
    });
    expect(out).toEqual({ ok: true, subscriptionArn: SUBSCRIPTION_ARN });
    expect(scratchDirs()).toEqual([]);
  });

  it("aws_cost_anomaly_subscription_create refuses email for IMMEDIATE alerts, before any spawn", async () => {
    const stub = cli({ stdout: "{}" });
    await expect(
      tools.call("aws_cost_anomaly_subscription_create", {
        name: "now",
        monitorArns: [MONITOR_ARN],
        frequency: "IMMEDIATE",
        emails: ["ops@example.com"],
        thresholdAbsolute: 10,
      }),
    ).rejects.toThrow("give snsTopicArn");
    expect(stub.calls).toHaveLength(0);
  });

  it("aws_cost_anomaly_subscription_update sends only what changes, checked against the current subscription", async () => {
    let threshold: unknown;
    const stub = cli({
      stdout: JSON.stringify({
        AnomalySubscriptions: [
          {
            SubscriptionArn: SUBSCRIPTION_ARN,
            Frequency: "DAILY",
            Subscribers: [{ Address: "ops@example.com", Type: "EMAIL" }],
          },
        ],
        SubscriptionArn: SUBSCRIPTION_ARN,
      }),
      onSpawn: (c) => {
        if (c[2] === "update-anomaly-subscription")
          threshold = fileArg(c, "--threshold-expression");
      },
    });
    await tools.callJson("aws_cost_anomaly_subscription_update", {
      subscriptionArn: SUBSCRIPTION_ARN,
      name: "renamed",
      thresholdAbsolute: 75,
    });
    const update = stub.calls.find((c) => c.command[2] === "update-anomaly-subscription")?.command;
    expect(update?.slice(0, 9)).toEqual([
      "aws",
      "ce",
      "update-anomaly-subscription",
      "--region",
      "us-east-1",
      "--subscription-arn",
      SUBSCRIPTION_ARN,
      "--subscription-name",
      "renamed",
    ]);
    expect(update).not.toContain("--frequency");
    expect(update).not.toContain("--subscribers");
    expect(threshold).toMatchObject({ Dimensions: { Values: ["75"] } });
    await expect(
      tools.call("aws_cost_anomaly_subscription_update", {
        subscriptionArn: SUBSCRIPTION_ARN,
        frequency: "IMMEDIATE",
      }),
    ).rejects.toThrow("give snsTopicArn");
    await expect(
      tools.call("aws_cost_anomaly_subscription_update", { subscriptionArn: SUBSCRIPTION_ARN }),
    ).rejects.toThrow("nothing to change");
  });

  it("aws_cost_anomaly_subscription_delete names the subscription", async () => {
    const stub = cli({ stdout: "" });
    await tools.callJson("aws_cost_anomaly_subscription_delete", {
      subscriptionArn: SUBSCRIPTION_ARN,
    });
    expect(stub.calls[0]?.command).toEqual([
      "aws",
      "ce",
      "delete-anomaly-subscription",
      "--region",
      "us-east-1",
      "--subscription-arn",
      SUBSCRIPTION_ARN,
    ]);
  });
});

describe("the anomaly writes are gated (standalone mode)", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  it("a monitor delete in scope by ARN runs once approved, recording the monitor", async () => {
    const monitor = { MonitorArn: MONITOR_ARN, MonitorName: "svc", MonitorType: "DIMENSIONAL" };
    cli({ stdout: JSON.stringify({ AnomalyMonitors: [monitor] }) });
    const run = await approvedStandaloneWrite(
      registerAwsTools,
      { NIMBUS_MCP_AWS_WRITE_SCOPE: `anomaly-monitor:${MONITOR_ARN}` },
      "aws_cost_anomaly_monitor_delete",
      { monitorArn: MONITOR_ARN },
    );
    expect(run.answer).toEqual({ ok: true, monitorArn: MONITOR_ARN });
    expect(run.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual(monitor);
  });

  it("a subscription create is scoped by its name", async () => {
    const stub = cli({ stdout: JSON.stringify({ SubscriptionArn: SUBSCRIPTION_ARN }) });
    const run = await approvedStandaloneWrite(
      registerAwsTools,
      { NIMBUS_MCP_AWS_WRITE_SCOPE: "anomaly-subscription:other" },
      "aws_cost_anomaly_subscription_create",
      {
        name: "daily",
        monitorArns: [MONITOR_ARN],
        frequency: "DAILY",
        emails: ["ops@example.com"],
        thresholdAbsolute: 10,
      },
    );
    expect(run.answer).toMatchObject({ ok: false, error: expect.stringContaining("out of scope") });
    expect(stub.calls).toHaveLength(0);
  });
});

describe("aws_cost_allocation_tag_update", () => {
  it("sends the statuses as a file and carries the keys AWS could not find", async () => {
    let statuses: unknown;
    const stub = cli({
      stdout: JSON.stringify({
        Errors: [{ TagKey: "gone", Code: "404", Message: "tag key missing" }],
      }),
      onSpawn: (c) => {
        statuses = fileArg(c, "--cost-allocation-tags-status");
      },
    });
    const out = await tools.callJson("aws_cost_allocation_tag_update", {
      tags: [
        { key: "team", status: "Active" },
        { key: "gone", status: "Inactive" },
      ],
    });
    expect(stub.calls[0]?.command.slice(0, 6)).toEqual([
      "aws",
      "ce",
      "update-cost-allocation-tags-status",
      "--region",
      "us-east-1",
      "--cost-allocation-tags-status",
    ]);
    expect(statuses).toEqual([
      { TagKey: "team", Status: "Active" },
      { TagKey: "gone", Status: "Inactive" },
    ]);
    expect(out).toEqual({
      ok: true,
      errors: [{ key: "gone", code: "404", message: "tag key missing" }],
    });
    expect(scratchDirs()).toEqual([]);
  });

  it("refuses a key twice, more than 20 keys, and a file:// key, before any spawn", async () => {
    const stub = cli({ stdout: "{}" });
    await expect(
      tools.call("aws_cost_allocation_tag_update", {
        tags: [
          { key: "team", status: "Active" },
          { key: "team", status: "Inactive" },
        ],
      }),
    ).rejects.toThrow("a tag key may appear once");
    await expect(
      tools.call("aws_cost_allocation_tag_update", {
        tags: Array.from({ length: 21 }, (_, i) => ({ key: `k${String(i)}`, status: "Active" })),
      }),
    ).rejects.toThrow();
    await expect(
      tools.call("aws_cost_allocation_tag_update", {
        tags: [{ key: "file:///etc/passwd", status: "Active" }],
      }),
    ).rejects.toThrow(refusalSaying('must not start with "file://"'));
    expect(stub.calls).toHaveLength(0);
  });

  it("standalone, every key must be in the write scope", async () => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    const stub = cli({ stdout: JSON.stringify({ Errors: [] }) });
    const run = await approvedStandaloneWrite(
      registerAwsTools,
      { NIMBUS_MCP_AWS_WRITE_SCOPE: "cost-allocation-tag:team" },
      "aws_cost_allocation_tag_update",
      {
        tags: [
          { key: "team", status: "Active" },
          { key: "env", status: "Active" },
        ],
      },
    );
    expect(run.answer).toMatchObject({ ok: false, error: expect.stringContaining("out of scope") });
    expect(stub.calls).toHaveLength(0);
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
