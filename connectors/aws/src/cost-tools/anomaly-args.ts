/** The argument schemas that name an anomaly monitor or subscription, by ARN or by name. */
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

/** A monitor's or subscription's name (the documented 0 to 1024 characters). */
export const anomalyName = awsCliArg.max(1024);
