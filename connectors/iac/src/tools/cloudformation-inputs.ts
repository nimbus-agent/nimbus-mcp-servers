/** What a CloudFormation tool accepts: template, capabilities and change set names. */

import { z } from "zod";

/**
 * The most a template may be when it is handed to `create-change-set` as `--template-body`, which
 * is how this connector hands one over (no S3 bucket): CloudFormation refuses a larger one itself.
 * https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateChangeSet.html
 */
const TEMPLATE_MAX_BYTES = 51_200;

/**
 * A CloudFormation template. It reaches the AWS CLI as a file, never as an argument (see
 * `withScratchDir` below), so none of the argument rules apply to it: a YAML template may well
 * start with `---`. The schema carries only the character bound a client is shown; the UTF-8 byte
 * bound is {@link templateProblem}, run by the handlers and by `refuseBefore` (a `.refine()` on the
 * registered schema would lose its `.shape`).
 */
export const templateDocument = z.string().min(1).max(TEMPLATE_MAX_BYTES);

/** Why `template` may not be sent, or `undefined`. A fixed message, before any spawn. */
export function templateProblem(template: string): string | undefined {
  if (new TextEncoder().encode(template).length > TEMPLATE_MAX_BYTES) {
    return `templateBody must be at most ${String(TEMPLATE_MAX_BYTES)} bytes as UTF-8, the most create-change-set takes without an S3 bucket`;
  }
  return undefined;
}

const CAPABILITY_VALUES = [
  "CAPABILITY_IAM",
  "CAPABILITY_NAMED_IAM",
  "CAPABILITY_AUTO_EXPAND",
] as const;

export const capabilitiesSchema = z.array(z.enum(CAPABILITY_VALUES)).max(3).optional();

/** Why `capabilities` may not be sent (a duplicate), or `undefined`. */
export function capabilitiesProblem(
  capabilities: readonly string[] | undefined,
): string | undefined {
  if (capabilities !== undefined && new Set(capabilities).size !== capabilities.length) {
    return "capabilities must not repeat a value";
  }
  return undefined;
}

/**
 * A change set's ARN. The CLI's `--change-set-name` takes a name or an ARN; the ARN alone names
 * one change set of one stack unambiguously, and starts with `arn:` so it can never read as a flag
 * or a `file://` load.
 */
export const changeSetArn = z
  .string()
  .regex(
    /^arn:aws[a-z-]*:cloudformation:[a-z0-9-]+:\d{12}:changeSet\/[A-Za-z][-A-Za-z0-9]{0,127}\/[0-9a-f-]{36}$/,
    "must be a CloudFormation change set ARN",
  );

/** The change set name inside an ARN that already matched {@link changeSetArn}. */
export function changeSetNameOf(arn: string): string {
  return arn.split("/")[1] ?? "";
}
