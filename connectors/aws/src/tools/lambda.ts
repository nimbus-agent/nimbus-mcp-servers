/** AWS Lambda: what a function's configuration may show, the two reads, and one invocation. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { awsCliArg, isRecord } from "../../../../shared/cli-json-kit.ts";
import type { createZodToolRegistrar } from "../../../../shared/mcp-tool-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { runCliCode, runCliOkThrowing } from "../../../../shared/run-cli-json.ts";
import { awsEnv } from "./cli.ts";

/**
 * One Lambda function as `--function-name` takes it: a name (letters, digits, `-`, `_`, at most 64),
 * a partial ARN (`<account>:function:<name>`) or a full ARN, each with an optional `:<version or
 * alias>` qualifier. The FunctionName pattern on
 * https://docs.aws.amazon.com/lambda/latest/api/API_GetFunctionConfiguration.html, narrowed to one
 * function: no list, no space, no other service's ARN.
 */
const LAMBDA_ARN_PREFIX = String.raw`(?:arn:aws[a-z-]*:lambda:[a-z]{2}(?:-[a-z]+)+-\d{1,2}:)`;
const LAMBDA_NAME_PART = String.raw`(?:${LAMBDA_ARN_PREFIX}?\d{12}:function:)?[\w-]{1,64}`;
const LAMBDA_QUALIFIER = String.raw`(?::(?:\$LATEST|[\w-]{1,128}))?`;
const lambdaFunctionName = awsCliArg.regex(
  new RegExp(`^${LAMBDA_NAME_PART}${LAMBDA_QUALIFIER}$`),
  "not a Lambda function name or ARN",
);

/** Longest status reason or description a projection carries. */
const LAMBDA_TEXT_MAX = 500;

/**
 * The fields of `aws lambda get-function-configuration` copied as they are, renamed. An explicit
 * allow-list: a field AWS adds later is dropped until it is added here. `Environment`,
 * `ImageConfigResponse` (its image config can carry an entrypoint's arguments, and its error text
 * quotes them) and anything else not listed never reach the answer.
 */
const LAMBDA_SCALARS = [
  ["FunctionName", "functionName"],
  ["FunctionArn", "functionArn"],
  ["Runtime", "runtime"],
  ["Handler", "handler"],
  ["Role", "role"],
  ["Description", "description"],
  ["MemorySize", "memorySize"],
  ["Timeout", "timeout"],
  ["CodeSize", "codeSize"],
  ["CodeSha256", "codeSha256"],
  ["Version", "version"],
  ["LastModified", "lastModified"],
  ["RevisionId", "revisionId"],
  ["PackageType", "packageType"],
  ["Architectures", "architectures"],
  ["State", "state"],
  ["StateReason", "stateReason"],
  ["StateReasonCode", "stateReasonCode"],
  ["LastUpdateStatus", "lastUpdateStatus"],
  ["LastUpdateStatusReason", "lastUpdateStatusReason"],
  ["LastUpdateStatusReasonCode", "lastUpdateStatusReasonCode"],
  ["KMSKeyArn", "kmsKeyArn"],
] as const;

/** A scalar (or a list of strings, for `Architectures`) as the projection keeps it, else undefined. */
function lambdaScalar(v: unknown): unknown {
  if (typeof v === "string") return v.slice(0, LAMBDA_TEXT_MAX);
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  return undefined;
}

/**
 * The projection of `aws lambda get-function-configuration --function-name <f>`
 * (https://docs.aws.amazon.com/cli/latest/reference/lambda/get-function-configuration.html), which,
 * unlike `get-function`, has no `Code.Location` (a presigned URL to the deployment package) to
 * leave out. The environment is reduced to its variable NAMES, sorted; no value, and not
 * `Environment.Error`, whose message can quote one. Layers are their ARNs.
 */
function projectLambda(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw) || typeof raw["FunctionName"] !== "string") {
    throw new Error("unexpected reply from aws lambda get-function-configuration");
  }
  return lambdaFields(raw, "camel");
}

/**
 * The one allow-list both Lambda reads apply, in either key style: `camel` for `aws_lambda_get`,
 * `aws` for `aws_lambda_list`, which keeps the AWS field names (and nesting) it has always returned,
 * because the gateway's `aws_lambda_invoke` before-state reads `Functions[].FunctionName`,
 * `Runtime`, `Handler`, `MemorySize`, `Timeout`, `LastModified` and `Description` from it. Either
 * way the environment is its sorted variable NAMES, and nothing else of `Environment`,
 * `ImageConfigResponse`, `Code` or an unlisted field is copied.
 */
function lambdaFields(
  raw: Record<string, unknown>,
  style: "camel" | "aws",
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [from, to] of LAMBDA_SCALARS) {
    const v = lambdaScalar(raw[from]);
    if (v !== undefined) out[style === "aws" ? from : to] = v;
  }
  const extras = lambdaExtras(raw);
  if (style === "aws") putAwsExtras(out, extras);
  else putCamelExtras(out, extras);
  return out;
}

type LambdaExtras = ReturnType<typeof lambdaExtras>;

/** The nested parts in the AWS key style, with the AWS nesting `aws_lambda_list` has always returned. */
function putAwsExtras(out: Record<string, unknown>, extras: LambdaExtras): void {
  if (extras.tracing !== undefined) out["TracingConfig"] = { Mode: extras.tracing };
  if (extras.storage !== undefined) out["EphemeralStorage"] = { Size: extras.storage };
  out["Layers"] = extras.layers.map((Arn) => ({ Arn }));
  out["EnvironmentVariableNames"] = extras.envNames;
}

/** The nested parts in the camel key style `aws_lambda_get` returns, flattened. */
function putCamelExtras(out: Record<string, unknown>, extras: LambdaExtras): void {
  if (extras.tracing !== undefined) out["tracingMode"] = extras.tracing;
  if (extras.storage !== undefined) out["ephemeralStorageSize"] = extras.storage;
  out["layers"] = extras.layers;
  out["environmentVariableNames"] = extras.envNames;
}

/** The nested parts of a Lambda configuration the projection keeps, before they are keyed. */
function lambdaExtras(raw: Record<string, unknown>): {
  readonly tracing: string | undefined;
  readonly storage: number | undefined;
  readonly layers: string[];
  readonly envNames: string[];
} {
  const tracing = isRecord(raw["TracingConfig"]) ? raw["TracingConfig"]["Mode"] : undefined;
  const storage = isRecord(raw["EphemeralStorage"]) ? raw["EphemeralStorage"]["Size"] : undefined;
  const layers = (Array.isArray(raw["Layers"]) ? raw["Layers"] : []).flatMap((l: unknown) =>
    isRecord(l) && typeof l["Arn"] === "string" ? [l["Arn"]] : [],
  );
  const env = isRecord(raw["Environment"]) ? raw["Environment"]["Variables"] : undefined;
  const envNames = isRecord(env) ? Object.keys(env).sort((a, b) => a.localeCompare(b)) : [];
  return {
    tracing: typeof tracing === "string" ? tracing : undefined,
    storage: typeof storage === "number" ? storage : undefined,
    layers,
    envNames,
  };
}

/**
 * The projection of `aws lambda list-functions`
 * (https://docs.aws.amazon.com/cli/latest/reference/lambda/list-functions.html): each
 * `Functions[]` entry through {@link lambdaFields} in the AWS key style, an entry naming no function
 * dropped, and the paging fields (`NextMarker`, `NextToken`) kept. An answer with no `Functions`
 * array stays without one, as the unprojected tool answered.
 */
function projectLambdaList(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const out: Record<string, unknown> = {};
  if (Array.isArray(raw["Functions"])) {
    out["Functions"] = raw["Functions"].flatMap((f: unknown) =>
      isRecord(f) && typeof f["FunctionName"] === "string" ? [lambdaFields(f, "aws")] : [],
    );
  }
  for (const k of ["NextMarker", "NextToken"] as const) {
    if (typeof raw[k] === "string") out[k] = raw[k];
  }
  return out;
}

/**
 * A Lambda CLI read, parsed. Not {@link awsJson}: its failure message for a reply that is not JSON
 * quotes the reply, and a Lambda reply holds the environment's values. A non-zero exit reports the
 * stderr as every aws tool does; the stdout is never quoted. An empty stdout is `{}`.
 */
async function lambdaRead(args: readonly string[], what: string): Promise<unknown> {
  const r = await runCliCode(["aws", "lambda", ...args, "--output", "json"], awsEnv());
  if (r.code !== 0) {
    throw new Error(`aws exited ${String(r.code)}: ${r.stderr.slice(0, 500)}`);
  }
  if (r.stdout.trim() === "") return {};
  try {
    return JSON.parse(r.stdout) as unknown;
  } catch {
    throw new Error(`invalid JSON from aws lambda ${what}`);
  }
}

/** `aws lambda get-function-configuration --function-name <f>`, parsed by {@link lambdaRead}. */
function lambdaConfiguration(functionName: string): Promise<unknown> {
  return lambdaRead(
    ["get-function-configuration", "--function-name", functionName],
    "get-function-configuration",
  );
}

export function registerLambdaReads(reg: ReturnType<typeof createZodToolRegistrar>): void {
  reg("aws_lambda_list", "List Lambda functions (first page).", z.object({}), async () =>
    jsonResult(projectLambdaList(await lambdaRead(["list-functions"], "list-functions"))),
  );

  reg(
    "aws_lambda_get",
    "Get one Lambda function's configuration (get-function-configuration): {functionName, functionArn, runtime, handler, role, memorySize, timeout, state, lastUpdateStatus, lastModified, packageType, architectures, layers, environmentVariableNames, ...}. Environment variables are names only, never values; no code download URL.",
    z.object({ functionName: lambdaFunctionName }),
    async (p) => jsonResult(projectLambda(await lambdaConfiguration(p.functionName))),
  );
}

/**
 * One `aws lambda invoke`, answered with the function's response. A response that is not JSON is
 * reported as `{ok: true}`.
 */
export async function invokeLambda(
  functionName: string,
  payloadJson: string | undefined,
): Promise<unknown> {
  // The CLI reads the payload from a file and writes the response to one. Both are the
  // caller's data, so the directory holding them is removed however the call ends — it used
  // to be left in the temp dir on every invocation.
  const dir = mkdtempSync(join(tmpdir(), "nimbus-aws-lambda-"));
  try {
    const outFile = join(dir, "response.json");
    if (payloadJson !== undefined && payloadJson !== "") {
      const pf = join(dir, "payload.json");
      writeFileSync(pf, payloadJson, "utf8");
      const cmd = [
        "aws",
        "lambda",
        "invoke",
        "--function-name",
        functionName,
        "--payload",
        `file://${pf}`,
        outFile,
      ];
      await runCliOkThrowing(cmd, awsEnv());
    } else {
      await runCliOkThrowing(
        ["aws", "lambda", "invoke", "--function-name", functionName, outFile],
        awsEnv(),
      );
    }
    let body: unknown;
    try {
      body = JSON.parse(readFileSync(outFile, "utf8")) as unknown;
    } catch {
      body = { ok: true };
    }
    return body;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
