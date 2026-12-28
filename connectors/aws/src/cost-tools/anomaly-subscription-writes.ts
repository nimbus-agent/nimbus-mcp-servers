/** The anomaly alert subscription writes: create, change and delete. */
import { z } from "zod";
import { awsCliArg, isRecord } from "../../../../shared/cli-json-kit.ts";
import { refusalOf } from "../../../../shared/error-text.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  subscriberProblem,
  subscribersDocument,
  subscriptionDocument,
  thresholdExpression,
} from "../cost-explorer.ts";
import { anomalyName, monitorArn, subscriptionArn } from "./anomaly-args.ts";
import { arnFrom, readSubscription } from "./anomaly-records.ts";
import { type AwsCostToolDeps, COST_REGION, email, withScratchJson } from "./cli.ts";

/** An SNS topic ARN, as an IMMEDIATE anomaly alert is sent to. */
const snsTopicArn = awsCliArg.regex(
  /^arn:aws[-a-zA-Z]*:sns:[a-z0-9-]+:\d{12}:[\w-]{1,256}(\.fifo)?$/,
  "not an SNS topic ARN",
);

const FREQUENCIES = ["DAILY", "IMMEDIATE", "WEEKLY"] as const;

/** The impact an alert fires at: an amount in the account's currency, or a percentage. */
const impactAmount = z.number().nonnegative().max(1e10);

const subscriptionChange = z.object({
  subscriptionArn,
  name: anomalyName.optional(),
  frequency: z.enum(FREQUENCIES).optional(),
  monitorArns: z.array(monitorArn).min(1).max(10).optional(),
  emails: z.array(email).min(1).max(10).optional(),
  snsTopicArn: snsTopicArn.optional(),
  thresholdAbsolute: impactAmount.optional(),
  thresholdPercent: impactAmount.optional(),
});
type SubscriptionChange = z.infer<typeof subscriptionChange>;

const nothingToChange = (p: SubscriptionChange): string | undefined =>
  [
    p.name,
    p.frequency,
    p.monitorArns,
    p.emails,
    p.snsTopicArn,
    p.thresholdAbsolute,
    p.thresholdPercent,
  ].every((v) => v === undefined)
    ? "nothing to change: give a name, frequency, monitorArns, subscribers or a threshold"
    : undefined;

/** Where a subscription sends its alerts today, from its raw record. */
function deliveryOf(current: Record<string, unknown>): {
  emails: string[] | undefined;
  snsTopicArn: string | undefined;
} {
  const subs = Array.isArray(current["Subscribers"]) ? current["Subscribers"].filter(isRecord) : [];
  const emails = subs
    .filter((s) => s["Type"] === "EMAIL" && typeof s["Address"] === "string")
    .map((s) => String(s["Address"]));
  const sns = subs.find((s) => s["Type"] === "SNS")?.["Address"];
  return {
    emails: emails.length > 0 ? emails : undefined,
    snsTopicArn: typeof sns === "string" ? sns : undefined,
  };
}

/** Why the change would leave the subscription unable to deliver, read against the current one. */
async function deliveryProblem(
  run: AwsCostToolDeps["run"],
  p: SubscriptionChange,
): Promise<string | undefined> {
  const newSubscribers = p.emails !== undefined || p.snsTopicArn !== undefined;
  if (p.frequency === undefined && !newSubscribers) return undefined;
  const now = await readSubscription(run, p.subscriptionArn);
  const delivery = newSubscribers ? p : deliveryOf(now);
  const frequency = p.frequency ?? (typeof now["Frequency"] === "string" ? now["Frequency"] : "");
  return subscriberProblem(frequency, delivery.emails, delivery.snsTopicArn);
}

export function registerAnomalySubscriptionWrites(deps: AwsCostToolDeps): void {
  const { registerWriteTool } = deps;

  registerWriteTool(
    "aws_cost_anomaly_subscription_create",
    {
      mutates: "aws.cost.anomaly_subscription.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "anomaly-subscription", value: p.name }),
      refuseBefore: (p) =>
        subscriberProblem(p.frequency, p.emails, p.snsTopicArn) ??
        refusalOf(() => subscriptionDocument(p)),
    },
    "Subscribe to a Cost Explorer anomaly monitor's alerts: IMMEDIATE alerts go to an SNS topic (snsTopicArn), DAILY and WEEKLY summaries to up to 10 emails. An alert fires when the anomaly's total impact is at least thresholdAbsolute (in the account's currency), or at least thresholdPercent of the expected spend; give one, or both and both must be met. Returns {ok, subscriptionArn}; the write scope names a new subscription by its name, and later changes by this ARN. Undone by aws_cost_anomaly_subscription_delete.",
    z.object({
      name: anomalyName,
      monitorArns: z.array(monitorArn).min(1).max(10),
      frequency: z.enum(FREQUENCIES),
      emails: z.array(email).min(1).max(10).optional(),
      snsTopicArn: snsTopicArn.optional(),
      thresholdAbsolute: impactAmount.optional(),
      thresholdPercent: impactAmount.optional(),
    }),
    async (p) => {
      const problem = subscriberProblem(p.frequency, p.emails, p.snsTopicArn);
      if (problem !== undefined) throw new Error(problem);
      const doc = subscriptionDocument(p);
      const reply = await withScratchJson({ subscription: doc }, (urls) =>
        deps.run([
          "ce",
          "create-anomaly-subscription",
          ...COST_REGION,
          "--anomaly-subscription",
          urls.subscription,
        ]),
      );
      return jsonResult({
        ok: true,
        subscriptionArn: arnFrom(reply, "SubscriptionArn", "create-anomaly-subscription"),
      });
    },
  );

  registerWriteTool(
    "aws_cost_anomaly_subscription_update",
    {
      mutates: "aws.cost.anomaly_subscription.update",
      recoverable: true,
      capturePreState: async (p) => readSubscription(deps.run, p.subscriptionArn),
      scopeTargetOf: (p) => ({ kind: "anomaly-subscription", value: p.subscriptionArn }),
      refuseBefore: (p) =>
        nothingToChange(p) ??
        (p.frequency !== undefined && (p.emails !== undefined || p.snsTopicArn !== undefined)
          ? subscriberProblem(p.frequency, p.emails, p.snsTopicArn)
          : undefined),
    },
    "Change a Cost Explorer anomaly subscription; only the fields given change. A new frequency or new subscribers are checked against the rest of the subscription (IMMEDIATE alerts go to an SNS topic, DAILY and WEEKLY to email). A new threshold replaces the old one. Returns {ok, subscriptionArn}.",
    subscriptionChange,
    async (p) => {
      const problem = nothingToChange(p) ?? (await deliveryProblem(deps.run, p));
      if (problem !== undefined) throw new Error(problem);
      const files: Record<string, unknown> = {};
      if (p.emails !== undefined || p.snsTopicArn !== undefined) {
        files["subscribers"] = subscribersDocument(p.emails, p.snsTopicArn);
      }
      if (p.thresholdAbsolute !== undefined || p.thresholdPercent !== undefined) {
        files["threshold"] = thresholdExpression({
          absolute: p.thresholdAbsolute,
          percent: p.thresholdPercent,
        });
      }
      await withScratchJson(files, (urls) =>
        deps.run([
          "ce",
          "update-anomaly-subscription",
          ...COST_REGION,
          "--subscription-arn",
          p.subscriptionArn,
          ...(p.name === undefined ? [] : ["--subscription-name", p.name]),
          ...(p.frequency === undefined ? [] : ["--frequency", p.frequency]),
          ...(p.monitorArns === undefined ? [] : ["--monitor-arn-list", ...p.monitorArns]),
          ...(urls["subscribers"] === undefined ? [] : ["--subscribers", urls["subscribers"]]),
          ...(urls["threshold"] === undefined ? [] : ["--threshold-expression", urls["threshold"]]),
        ]),
      );
      return jsonResult({ ok: true, subscriptionArn: p.subscriptionArn });
    },
  );

  registerWriteTool(
    "aws_cost_anomaly_subscription_delete",
    {
      mutates: "aws.cost.anomaly_subscription.delete",
      recoverable: false,
      capturePreState: async (p) => readSubscription(deps.run, p.subscriptionArn),
      scopeTargetOf: (p) => ({ kind: "anomaly-subscription", value: p.subscriptionArn }),
    },
    "Delete a Cost Explorer anomaly subscription; its subscribers stop receiving alerts. Returns {ok, subscriptionArn}.",
    z.object({ subscriptionArn }),
    async (p) => {
      await deps.runOk([
        "ce",
        "delete-anomaly-subscription",
        ...COST_REGION,
        "--subscription-arn",
        p.subscriptionArn,
      ]);
      return jsonResult({ ok: true, subscriptionArn: p.subscriptionArn });
    },
  );
}
