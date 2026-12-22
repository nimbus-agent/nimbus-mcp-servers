/** What the aws cost tools answer when a write cannot be honoured or a reply is not the expected one. */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureTools,
  type SpawnStub,
  stubSpawnScript,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { updatedBudgetDocument } from "../src/budgets.ts";
import { ceSubscription } from "../src/cost-explorer.ts";
import { cohRecommendation } from "../src/cost-hub.ts";
import { registerAwsTools } from "../src/tools.ts";
import { fileArg } from "./cost-tools-fixtures.ts";

const ACCOUNT = { AWS_ACCOUNT_ID: "123456789012" };
const MONITOR_ARN = "arn:aws:ce::123456789012:anomalymonitor/m-1";
const SUBSCRIPTION_ARN = "arn:aws:ce::123456789012:anomalysubscription/s-1";

let tools: CapturedTools;
let spawn: SpawnStub | undefined;

function cli(script: Parameters<typeof stubSpawnScript>[0]): SpawnStub {
  spawn?.restore();
  spawn = stubSpawnScript(script);
  return spawn;
}

afterEach(() => {
  spawn?.restore();
  spawn = undefined;
  resetConnectorModeForTests();
});

describe("in gateway mode", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("gateway");
    tools = captureTools(registerAwsTools);
  });

  it("passes on a describe-budget failure that is not a missing budget", async () => {
    cli(() => ({ exitCode: 254, stderr: "AccessDeniedException" }));
    await expect(
      withEnv(ACCOUNT, () => tools.call("aws_budget_get", { name: "monthly" })),
    ).rejects.toThrow("aws exited 254: AccessDeniedException");
  });

  it("passes on a recommendation failure that is not a missing opt-in", async () => {
    cli(() => ({ exitCode: 254, stderr: "ThrottlingException" }));
    await expect(tools.call("aws_cost_recommendation_list", {})).rejects.toThrow(
      "aws exited 254: ThrottlingException",
    );
  });

  it("refuses a monitor create reply that carries no ARN", async () => {
    cli(() => ({ stdout: "{}" }));
    await expect(
      tools.call("aws_cost_anomaly_monitor_create", { name: "m", dimension: "SERVICE" }),
    ).rejects.toThrow("unexpected reply from aws ce create-anomaly-monitor");
  });

  it("sends new subscribers of a subscription as a file", async () => {
    let subscribers: unknown;
    cli((command) => {
      if (command[2] === "update-anomaly-subscription") {
        subscribers = fileArg(command, "--subscribers");
        return { stdout: "{}" };
      }
      return { stdout: JSON.stringify({ AnomalySubscriptions: [{ Frequency: "DAILY" }] }) };
    });
    expect(
      await tools.callJson("aws_cost_anomaly_subscription_update", {
        subscriptionArn: SUBSCRIPTION_ARN,
        emails: ["ops@example.com"],
      }),
    ).toEqual({ ok: true, subscriptionArn: SUBSCRIPTION_ARN });
    expect(subscribers).toEqual([{ Address: "ops@example.com", Type: "EMAIL" }]);
  });
});

describe("refused before the owner is asked (standalone mode)", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  const refused = (tool: string, scope: string, args: Record<string, unknown>) =>
    approvedStandaloneWrite(
      registerAwsTools,
      { NIMBUS_MCP_AWS_WRITE_SCOPE: scope },
      tool,
      args,
    ).then((run) => run.answer);

  it("a monitor that names both a dimension and linked accounts", async () => {
    const stub = cli(() => ({ stdout: "{}" }));
    await expect(
      refused("aws_cost_anomaly_monitor_create", "anomaly-monitor:m", {
        name: "m",
        dimension: "SERVICE",
        linkedAccounts: ["123456789012"],
      }),
    ).resolves.toMatchObject({ ok: false, error: expect.stringContaining("dimension") });
    expect(stub.calls).toEqual([]);
  });

  it("a subscription change that changes nothing", async () => {
    const stub = cli(() => ({ stdout: "{}" }));
    await expect(
      refused("aws_cost_anomaly_subscription_update", `anomaly-subscription:${SUBSCRIPTION_ARN}`, {
        subscriptionArn: SUBSCRIPTION_ARN,
      }),
    ).resolves.toMatchObject({ ok: false, error: expect.stringContaining("nothing to change") });
    expect(stub.calls).toEqual([]);
  });

  it("email subscribers for IMMEDIATE alerts", async () => {
    const stub = cli(() => ({ stdout: "{}" }));
    await expect(
      refused("aws_cost_anomaly_subscription_update", `anomaly-subscription:${SUBSCRIPTION_ARN}`, {
        subscriptionArn: SUBSCRIPTION_ARN,
        frequency: "IMMEDIATE",
        emails: ["ops@example.com"],
      }),
    ).resolves.toMatchObject({ ok: false, error: expect.stringContaining("SNS") });
    expect(stub.calls).toEqual([]);
  });

  it("but not a change that gives no frequency to check the subscribers against", async () => {
    cli(() => ({ stdout: JSON.stringify({ AnomalySubscriptions: [{ Frequency: "DAILY" }] }) }));
    await expect(
      refused("aws_cost_anomaly_subscription_update", `anomaly-subscription:${SUBSCRIPTION_ARN}`, {
        subscriptionArn: SUBSCRIPTION_ARN,
        name: "renamed",
      }),
    ).resolves.toMatchObject({ ok: true });
  });
});

describe("the reply readers", () => {
  it("keeps a budget's planned limits and drops the current period's when nothing sets them", () => {
    const next = updatedBudgetDocument(
      { BudgetName: "b", BudgetLimit: { Amount: "1" }, PlannedBudgetLimits: { "1": {} } },
      {},
    );
    expect(next).toEqual({ BudgetName: "b", PlannedBudgetLimits: { "1": {} } });
  });

  it("drops a subscriber that has no address", () => {
    const sub = ceSubscription({
      SubscriptionArn: SUBSCRIPTION_ARN,
      MonitorArnList: [MONITOR_ARN],
      Subscribers: [{ Type: "EMAIL" }, { Type: "EMAIL", Address: "a@example.com" }],
    });
    expect(sub?.subscribers.map((s) => s.address)).toEqual(["a@example.com"]);
  });

  it("reads a numeric refresh time as epoch seconds", () => {
    const rec = cohRecommendation({ recommendationId: "r-1", lastRefreshTimestamp: 1_700_000_000 });
    expect(rec?.createdAt).toBe("2023-11-14T22:13:20.000Z");
  });
});
