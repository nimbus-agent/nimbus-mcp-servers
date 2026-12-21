import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  type CapturedTools,
  captureTools,
  type SpawnStub,
  stubSpawn,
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
