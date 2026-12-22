/** Cost anomaly detection, read side: the anomalies, the monitors and the alert subscriptions. */
import { z } from "zod";
import { awsCliArg } from "../../../../shared/cli-json-kit.ts";
import { cliDay, cliEndDay, costWindow } from "../../../../shared/cost-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { ceAnomaly, ceMonitor, ceSubscription, cliPage } from "../cost-explorer.ts";
import { monitorArn } from "./anomaly-args.ts";
import {
  type AwsCostToolDeps,
  CE_ANOMALY_PAGING,
  CE_CHARGE,
  COST_REGION,
  epochMs,
  limit,
  pageArgs,
} from "./cli.ts";

export function registerAnomalyReads(deps: AwsCostToolDeps): void {
  const { reg } = deps;

  reg(
    "aws_cost_anomaly_list",
    `Cost anomalies Cost Explorer detected (get-anomalies), each {id, startDate, endDate, monitorArn, dimensionValue, feedback, score: {max, current}, impact: {total, actual, expected, percentage, max}, rootCauses}, as {items, nextCursor, skipped}. ${CE_CHARGE} Window: anomalies whose end falls in sinceMs/untilMs (default the last 30 days, at most 90: AWS keeps them 90 days). Narrow by monitorArn or feedback (YES, NO, PLANNED_ACTIVITY).`,
    z.object({
      sinceMs: epochMs.optional(),
      untilMs: epochMs.optional(),
      monitorArn: monitorArn.optional(),
      feedback: z.enum(["YES", "NO", "PLANNED_ACTIVITY"]).optional(),
      limit,
      cursor: awsCliArg.max(8192).optional(),
    }),
    async (p) => {
      const window = costWindow(p.sinceMs, p.untilMs, deps.now(), { defaultDays: 30, maxDays: 90 });
      const reply = await deps.run([
        "ce",
        "get-anomalies",
        ...COST_REGION,
        "--date-interval",
        `StartDate=${cliDay(window.startMs ?? 0)},EndDate=${cliEndDay(window.endMs)}`,
        ...(p.monitorArn === undefined ? [] : ["--monitor-arn", p.monitorArn]),
        ...(p.feedback === undefined ? [] : ["--feedback", p.feedback]),
        ...pageArgs(p.limit, p.cursor, CE_ANOMALY_PAGING),
      ]);
      return jsonResult(
        cliPage(reply, "Anomalies", ceAnomaly, "ce get-anomalies", CE_ANOMALY_PAGING.tokenKey),
      );
    },
  );

  reg(
    "aws_cost_anomaly_monitor_list",
    `The account's cost anomaly monitors (get-anomaly-monitors), each {arn, name, type, dimension, specification, createdAt, lastEvaluatedAt}, as {items, nextCursor, skipped}. ${CE_CHARGE}`,
    z.object({ limit, cursor: awsCliArg.max(8192).optional() }),
    async (p) =>
      jsonResult(
        cliPage(
          await deps.run([
            "ce",
            "get-anomaly-monitors",
            ...COST_REGION,
            ...pageArgs(p.limit, p.cursor, CE_ANOMALY_PAGING),
          ]),
          "AnomalyMonitors",
          ceMonitor,
          "ce get-anomaly-monitors",
          CE_ANOMALY_PAGING.tokenKey,
        ),
      ),
  );

  reg(
    "aws_cost_anomaly_subscription_list",
    `The account's cost anomaly alert subscriptions (get-anomaly-subscriptions), each {arn, name, frequency, monitorArns, subscribers: [{address, type, status}], thresholdExpression}, as {items, nextCursor, skipped}; monitorArn narrows to one monitor's. ${CE_CHARGE}`,
    z.object({
      monitorArn: monitorArn.optional(),
      limit,
      cursor: awsCliArg.max(8192).optional(),
    }),
    async (p) =>
      jsonResult(
        cliPage(
          await deps.run([
            "ce",
            "get-anomaly-subscriptions",
            ...COST_REGION,
            ...(p.monitorArn === undefined ? [] : ["--monitor-arn", p.monitorArn]),
            ...pageArgs(p.limit, p.cursor, CE_ANOMALY_PAGING),
          ]),
          "AnomalySubscriptions",
          ceSubscription,
          "ce get-anomaly-subscriptions",
          CE_ANOMALY_PAGING.tokenKey,
        ),
      ),
  );
}
