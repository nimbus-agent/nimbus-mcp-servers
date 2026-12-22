/** The cost anomaly tools: the monitor and subscription reads and writes. */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureTools,
  type SpawnStub,
  stubSpawn,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerAwsTools } from "../src/tools.ts";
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
