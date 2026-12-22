/** The argument schemas that name an anomaly monitor or subscription, shared by their reads and writes. */
import { awsCliArg } from "../../../../shared/cli-json-kit.ts";

/** An anomaly monitor's ARN, as Cost Explorer issues it. */
export const monitorArn = awsCliArg.regex(
  /^arn:aws[-a-z0-9]*:ce::\d{12}:anomalymonitor\/[-a-zA-Z0-9]+$/,
  "not an anomaly monitor ARN",
);

/** An anomaly subscription's ARN, as Cost Explorer issues it. */
export const subscriptionArn = awsCliArg.regex(
  /^arn:aws[-a-z0-9]*:ce::\d{12}:anomalysubscription\/[-a-zA-Z0-9]+$/,
  "not an anomaly subscription ARN",
);
