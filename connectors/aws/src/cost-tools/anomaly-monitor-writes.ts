/** The anomaly monitor writes: create, rename and delete. */
import { z } from "zod";
import { awsCliArg } from "../../../../shared/cli-json-kit.ts";
import { refusalOf } from "../../../../shared/error-text.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { MONITOR_DIMENSIONS, monitorDocument } from "../cost-explorer.ts";
import { anomalyName, monitorArn } from "./anomaly-args.ts";
import { arnFrom, readMonitor } from "./anomaly-records.ts";
import { type AwsCostToolDeps, accountIdArg, COST_REGION, withScratchJson } from "./cli.ts";

export function registerAnomalyMonitorWrites(deps: AwsCostToolDeps): void {
  const { registerWriteTool } = deps;

  registerWriteTool(
    "aws_cost_anomaly_monitor_create",
    {
      mutates: "aws.cost.anomaly_monitor.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "anomaly-monitor", value: p.name }),
      refuseBefore: (p) => refusalOf(() => monitorDocument(p)),
    },
    "Create a Cost Explorer anomaly monitor: AWS-managed over a dimension (SERVICE, LINKED_ACCOUNT, or TAG / COST_CATEGORY with its key), or custom over up to 10 linkedAccounts — exactly one of dimension or linkedAccounts. Returns {ok, monitorArn}; the write scope names a new monitor by its name, and later changes by this ARN. Undone by aws_cost_anomaly_monitor_delete.",
    z.object({
      name: anomalyName,
      dimension: z.enum(MONITOR_DIMENSIONS).optional(),
      key: awsCliArg.max(1024).optional(),
      linkedAccounts: z.array(accountIdArg).min(1).max(10).optional(),
    }),
    async (p) => {
      const doc = monitorDocument(p);
      const reply = await withScratchJson({ monitor: doc }, (urls) =>
        deps.run([
          "ce",
          "create-anomaly-monitor",
          ...COST_REGION,
          "--anomaly-monitor",
          urls.monitor,
        ]),
      );
      return jsonResult({
        ok: true,
        monitorArn: arnFrom(reply, "MonitorArn", "create-anomaly-monitor"),
      });
    },
  );

  registerWriteTool(
    "aws_cost_anomaly_monitor_update",
    {
      mutates: "aws.cost.anomaly_monitor.update",
      recoverable: true,
      capturePreState: async (p) => readMonitor(deps.run, p.monitorArn),
      scopeTargetOf: (p) => ({ kind: "anomaly-monitor", value: p.monitorArn }),
    },
    "Rename a Cost Explorer anomaly monitor (its name is all AWS lets change). Returns {ok, monitorArn}.",
    z.object({ monitorArn, name: anomalyName }),
    async (p) => {
      await deps.run([
        "ce",
        "update-anomaly-monitor",
        ...COST_REGION,
        "--monitor-arn",
        p.monitorArn,
        "--monitor-name",
        p.name,
      ]);
      return jsonResult({ ok: true, monitorArn: p.monitorArn });
    },
  );

  registerWriteTool(
    "aws_cost_anomaly_monitor_delete",
    {
      mutates: "aws.cost.anomaly_monitor.delete",
      // A new monitor can be made from the recorded one, but it starts learning again.
      recoverable: false,
      capturePreState: async (p) => readMonitor(deps.run, p.monitorArn),
      scopeTargetOf: (p) => ({ kind: "anomaly-monitor", value: p.monitorArn }),
    },
    "Delete a Cost Explorer anomaly monitor. Returns {ok, monitorArn}.",
    z.object({ monitorArn }),
    async (p) => {
      await deps.runOk([
        "ce",
        "delete-anomaly-monitor",
        ...COST_REGION,
        "--monitor-arn",
        p.monitorArn,
      ]);
      return jsonResult({ ok: true, monitorArn: p.monitorArn });
    },
  );
}
