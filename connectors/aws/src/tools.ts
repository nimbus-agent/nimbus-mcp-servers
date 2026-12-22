import { z } from "zod";
import { awsCliArg } from "../../../shared/cli-json-kit.ts";
import type { ConsentServer } from "../../../shared/consent-kit.ts";
import { createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult as jsonResult,
} from "../../../shared/mcp-tool-kit.ts";
import { runCliOkThrowing } from "../../../shared/run-cli-json.ts";
import { registerAwsCostTools } from "./cost-tools.ts";
import { awsEnv, awsJson } from "./tools/cli.ts";
import { registerEc2Reads } from "./tools/ec2.ts";
import { registerEcsReads } from "./tools/ecs.ts";
import { invokeLambda, registerLambdaReads } from "./tools/lambda.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const AWS_TOOL_NAMES = [
  "aws_cost_recommendation_list",
  "aws_cost_allocation_tag_list",
  "aws_budget_list",
  "aws_budget_get",
  "aws_cost_anomaly_list",
  "aws_cost_anomaly_monitor_list",
  "aws_cost_anomaly_subscription_list",
  "aws_cost_list",
  "aws_budget_create",
  "aws_budget_update",
  "aws_budget_delete",
  "aws_cost_anomaly_monitor_create",
  "aws_cost_anomaly_monitor_update",
  "aws_cost_anomaly_monitor_delete",
  "aws_cost_anomaly_subscription_create",
  "aws_cost_anomaly_subscription_update",
  "aws_cost_anomaly_subscription_delete",
  "aws_cost_allocation_tag_update",
  "aws_ecs_service_list",
  "aws_ecs_service_get",
  "aws_lambda_list",
  "aws_lambda_get",
  "aws_ec2_instance_get",
  "aws_ecs_service_update",
  "aws_lambda_invoke",
  "aws_ec2_instance_stop",
  "aws_ec2_instance_start",
] as const;

export function registerAwsTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));

  /**
   * Every MUTATING aws tool goes through here. Outside the gateway this adds the
   * consent gate, the write-scope allow-list, the mutation budget and the audit record; inside
   * the gateway it is a pass-through, because executor.ts (I2) is the gate there.
   */
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "aws",
    scopeEnv: "NIMBUS_MCP_AWS_WRITE_SCOPE",
    scopeKinds: [
      "cluster",
      "function",
      "instance",
      "budget",
      "anomaly-monitor",
      "anomaly-subscription",
      "cost-allocation-tag",
    ],
  });

  registerAwsCostTools({
    reg,
    registerWriteTool,
    run: (args) => awsJson([...args]),
    runOk: (args) => runCliOkThrowing(["aws", ...args], awsEnv()),
    now: () => Date.now(),
  });

  // The order of these registrations is the order of the tool list.
  registerEcsReads(reg);
  registerLambdaReads(reg);
  registerEc2Reads(reg);

  registerWriteTool(
    "aws_ecs_service_update",
    {
      mutates: "aws.ecs.service.update",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "cluster", value: p.cluster }),
    },
    "Update ECS service (e.g. new task definition).",
    z.object({
      cluster: awsCliArg,
      service: awsCliArg,
      taskDefinition: awsCliArg,
    }),
    async (p) => {
      const cmd = [
        "aws",
        "ecs",
        "update-service",
        "--cluster",
        p.cluster,
        "--service",
        p.service,
        "--task-definition",
        p.taskDefinition,
        "--force-new-deployment",
      ];
      await runCliOkThrowing(cmd, awsEnv());
      return jsonResult({ ok: true });
    },
  );

  registerWriteTool(
    "aws_lambda_invoke",
    {
      mutates: "aws.lambda.invoke",
      // An invocation can have side effects nothing undoes, and none can be captured beforehand.
      // What the audit record holds is which function was run. The tool takes no qualifier, and
      // reading the function's configuration would be a new CLI call, so neither is recorded.
      recoverable: false,
      capturePreState: (p) => Promise.resolve({ functionName: p.functionName }),
      scopeTargetOf: (p) => ({ kind: "function", value: p.functionName }),
    },
    "Invoke a Lambda function.",
    z.object({
      functionName: awsCliArg,
      // Written to a temp file the CLI is pointed at with file://, never passed as an argument.
      payloadJson: z.string().optional(),
    }),
    async (p) => jsonResult(await invokeLambda(p.functionName, p.payloadJson)),
  );

  // The two EC2 actions are WRITES. They were registered as reads, which in standalone mode offered
  // them to every client with no consent prompt, scope check, budget or audit record.
  registerWriteTool(
    "aws_ec2_instance_stop",
    {
      mutates: "aws.ec2.instance.stop",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "instance", value: p.instanceIds }),
    },
    "Stop EC2 instances.",
    z.object({ instanceIds: awsCliArg }),
    async (p) => {
      await runCliOkThrowing(
        ["aws", "ec2", "stop-instances", "--instance-ids", p.instanceIds],
        awsEnv(),
      );
      return jsonResult({ ok: true });
    },
  );

  registerWriteTool(
    "aws_ec2_instance_start",
    {
      mutates: "aws.ec2.instance.start",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "instance", value: p.instanceIds }),
    },
    "Start EC2 instances.",
    z.object({ instanceIds: awsCliArg }),
    async (p) => {
      await runCliOkThrowing(
        ["aws", "ec2", "start-instances", "--instance-ids", p.instanceIds],
        awsEnv(),
      );
      return jsonResult({ ok: true });
    },
  );
}
