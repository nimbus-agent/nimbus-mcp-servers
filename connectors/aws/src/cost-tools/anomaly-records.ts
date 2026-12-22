/** What the monitor and subscription writes share: reading one record by ARN, and checking a reply. */
import { awsCliArg, isRecord } from "../../../../shared/cli-json-kit.ts";
import { type AwsCostToolDeps, COST_REGION } from "./cli.ts";

/** A monitor's or subscription's name (the documented 0 to 1024 characters). */
export const anomalyName = awsCliArg.max(1024);

/** The message of a document builder's refusal, for `refuseBefore`. */
export function refusalOf(build: () => unknown): string | undefined {
  try {
    build();
    return undefined;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** One record of a `--<kind>-arn-list` read, raw, or "<what> not found". */
async function oneByArn(
  run: AwsCostToolDeps["run"],
  command: string,
  flag: string,
  key: string,
  arn: string,
  what: string,
): Promise<Record<string, unknown>> {
  const reply = await run(["ce", command, ...COST_REGION, flag, arn]);
  const list = isRecord(reply) ? reply[key] : undefined;
  const found = Array.isArray(list) ? list.find((r) => isRecord(r)) : undefined;
  if (!isRecord(found)) throw new Error(`${what} not found`);
  return found;
}

export const readMonitor = (run: AwsCostToolDeps["run"], arn: string) =>
  oneByArn(
    run,
    "get-anomaly-monitors",
    "--monitor-arn-list",
    "AnomalyMonitors",
    arn,
    "anomaly monitor",
  );

export const readSubscription = (run: AwsCostToolDeps["run"], arn: string) =>
  oneByArn(
    run,
    "get-anomaly-subscriptions",
    "--subscription-arn-list",
    "AnomalySubscriptions",
    arn,
    "anomaly subscription",
  );

/** The ARN a create replied with, or an error naming the command. */
export function arnFrom(reply: unknown, key: string, command: string): string {
  const arn = isRecord(reply) ? reply[key] : undefined;
  if (typeof arn !== "string" || arn === "")
    throw new Error(`unexpected reply from aws ce ${command}`);
  return arn;
}
