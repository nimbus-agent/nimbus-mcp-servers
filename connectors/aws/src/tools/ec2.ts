/** Amazon EC2: the instance id a tool takes, and the read of one instance's state. */
import { z } from "zod";
import { awsCliArg, isRecord } from "../../../../shared/cli-json-kit.ts";
import type { createZodToolRegistrar } from "../../../../shared/mcp-tool-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { awsJson } from "./cli.ts";

/** One EC2 instance id: `i-` and 8 to 17 lowercase hex digits (the long and the legacy short form). */
const ec2InstanceId = awsCliArg.regex(/^i-[0-9a-f]{8,17}$/, "not an EC2 instance id (i-...)");

/**
 * The projection of `aws ec2 describe-instances --instance-ids <id>`. Field names are those on
 * https://docs.aws.amazon.com/cli/latest/reference/ec2/describe-instances.html:
 * `Reservations[].Instances[]` with `InstanceId`, `InstanceType`, `LaunchTime`, `State{Code,Name}`,
 * `IamInstanceProfile{Arn,Id}` and `Tags[]{Key,Value}`. No instance in the reply (AWS omits one you
 * do not own) throws "instance not found".
 */
function projectInstance(raw: unknown): Record<string, unknown> {
  const reservations =
    isRecord(raw) && Array.isArray(raw["Reservations"]) ? raw["Reservations"] : [];
  const instances: unknown[] = reservations.flatMap((r: unknown) =>
    isRecord(r) && Array.isArray(r["Instances"]) ? r["Instances"] : [],
  );
  const first = instances.find((i) => isRecord(i) && typeof i["InstanceId"] === "string");
  if (!isRecord(first)) throw new Error("instance not found");
  return instanceView(first);
}

/** One `Instances[]` entry, whose `InstanceId` is a string, as the tools report it. */
function instanceView(i: Record<string, unknown>): Record<string, unknown> {
  const state = isRecord(i["State"]) ? i["State"]["Name"] : undefined;
  const profile = isRecord(i["IamInstanceProfile"]) ? i["IamInstanceProfile"]["Arn"] : undefined;
  const tags = (Array.isArray(i["Tags"]) ? i["Tags"] : [])
    .filter(isRecord)
    .map((t) => ({ key: t["Key"], value: t["Value"] }));
  return {
    instanceId: i["InstanceId"],
    state: typeof state === "string" ? state : undefined,
    instanceType: i["InstanceType"],
    launchTime: i["LaunchTime"],
    tags,
    iamProfileArn: typeof profile === "string" ? profile : undefined,
  };
}

export function registerEc2Reads(reg: ReturnType<typeof createZodToolRegistrar>): void {
  reg(
    "aws_ec2_instance_get",
    "Get one EC2 instance's state: {instanceId, state, instanceType, launchTime, tags, iamProfileArn}. The before-state of a start or a stop.",
    z.object({ instanceId: ec2InstanceId }),
    async (p) => {
      try {
        return jsonResult(
          projectInstance(
            await awsJson(["ec2", "describe-instances", "--instance-ids", p.instanceId]),
          ),
        );
      } catch (e) {
        // The error code for a well-formed id that does not exist is InvalidInstanceID.NotFound
        // (EC2 error codes); the describe-instances page names none, so the code is matched here.
        if (e instanceof Error && /InvalidInstanceID.NotFound/.test(e.message)) {
          throw new Error("instance not found", { cause: e });
        }
        throw e;
      }
    },
  );
}
