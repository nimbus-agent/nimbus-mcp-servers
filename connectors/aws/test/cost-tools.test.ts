import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureTools,
  refusalSaying,
  type SpawnStub,
  stubSpawn,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerAwsTools } from "../src/tools.ts";
import { BUDGET, cliWithAccount } from "./cost-budgets.test.ts";
import { DAY_MS, fileArg, SINCE, scratchDirs, UNTIL } from "./cost-tools-fixtures.ts";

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
