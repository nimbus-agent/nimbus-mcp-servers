/** The Lambda tools: invocation, and what the two configuration reads let through. */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureTools,
  refusalSaying,
  type SpawnStub,
  stubSpawn,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerAwsTools } from "../src/tools.ts";

let tools: CapturedTools;
let spawn: SpawnStub | undefined;
/** Directories aws_lambda_invoke created during a test, removed afterwards by full path. */
const lambdaDirs = new Set<string>();

/** Answer every aws call with this reply, replacing any stub already installed. */
function cli(reply: Parameters<typeof stubSpawn>[0]): SpawnStub {
  spawn?.restore();
  spawn = stubSpawn(reply);
  return spawn;
}

/** Remember the temp dir a lambda invocation wrote into, so it can be removed. */
function trackLambdaDir(command: readonly string[] | undefined): void {
  const outFile = command?.at(-1);
  if (outFile === undefined) return;
  const dir = dirname(outFile);
  // Only ever a directory the connector made under the system temp dir, never anything else.
  if (dir.startsWith(join(tmpdir(), "nimbus-aws-lambda-"))) lambdaDirs.add(dir);
}

/**
 * Assert the temp dir an invocation wrote into is gone. Checked to BE such a directory first, so a
 * command that recorded no response path cannot pass as "nothing left behind".
 */
function expectLambdaDirRemoved(command: readonly string[] | undefined): void {
  trackLambdaDir(command);
  const dir = dirname(command?.at(-1) ?? "");
  expect(dir.startsWith(join(tmpdir(), "nimbus-aws-lambda-"))).toBe(true);
  expect(existsSync(dir)).toBe(false);
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerAwsTools);
});

afterEach(() => {
  spawn?.restore();
  spawn = undefined;
  for (const dir of lambdaDirs) rmSync(dir, { recursive: true, force: true });
  lambdaDirs.clear();
  resetConnectorModeForTests();
});

describe("aws_lambda_invoke", () => {
  it("invokes without a payload file when none is given", async () => {
    const stub = cli({ stdout: "" });
    // Nothing is written to the response file by the stub, so the fallback answer is reported.
    expect(await tools.callJson("aws_lambda_invoke", { functionName: "fn" })).toEqual({
      ok: true,
    });
    const command = stub.calls[0]?.command;
    expect(command?.slice(0, 5)).toEqual(["aws", "lambda", "invoke", "--function-name", "fn"]);
    expect(command).toHaveLength(6);
    expectLambdaDirRemoved(command);
  });

  it("hands the CLI the payload as a file and answers with the function's response", async () => {
    let payloadSeen: string | undefined;
    const stub = cli({
      stdout: "",
      // What the real CLI does while it runs: read the payload file, write the response file.
      onSpawn: (command) => {
        payloadSeen = readFileSync((command[6] ?? "").slice("file://".length), "utf8");
        writeFileSync(command.at(-1) ?? "", '{"StatusCode":200}', "utf8");
      },
    });
    expect(
      await tools.callJson("aws_lambda_invoke", { functionName: "fn", payloadJson: '{"a":1}' }),
    ).toEqual({ StatusCode: 200 });
    const command = stub.calls[0]?.command;
    expect(command?.slice(0, 6)).toEqual([
      "aws",
      "lambda",
      "invoke",
      "--function-name",
      "fn",
      "--payload",
    ]);
    expect(command?.[6]).toStartWith("file://");
    expect(payloadSeen).toBe('{"a":1}');
    // The payload and the response are the caller's data: neither stays in the temp dir.
    expectLambdaDirRemoved(command);
  });

  for (const payloadJson of [undefined, '{"a":1}']) {
    it(`throws aws's exit code and stderr, leaving nothing behind (${payloadJson === undefined ? "no " : ""}payload)`, async () => {
      const stub = cli({ exitCode: 255, stderr: "ResourceNotFound" });
      await expect(
        tools.call("aws_lambda_invoke", {
          functionName: "fn",
          ...(payloadJson === undefined ? {} : { payloadJson }),
        }),
      ).rejects.toThrow("aws exited 255: ResourceNotFound");
      expectLambdaDirRemoved(stub.calls[0]?.command);
    });
  }
});

describe("aws_lambda_invoke is not recoverable (standalone mode)", () => {
  it("audits which function was invoked as the pre-state, adding no CLI call", async () => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    const stub = cli({ stdout: "" });
    const run = await approvedStandaloneWrite(
      registerAwsTools,
      { NIMBUS_MCP_AWS_WRITE_SCOPE: "function:fn" },
      "aws_lambda_invoke",
      { functionName: "fn" },
    );
    trackLambdaDir(stub.calls[0]?.command);
    expect(stub.calls).toHaveLength(1);
    expect(run.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual({
      functionName: "fn",
    });
    expect(run.chain.ok).toBe(true);
  });
});

describe("aws_lambda_list projects each function", () => {
  const SECRETS = {
    env: "fake-secret-51ListEnvValueNotReal",
    envError: "env-error-quotes-fake-secret-51ListEnvError",
    image: "image-config-arg-secret-value",
    imageError: "image-error-secret-value",
    unlisted: "unlisted-field-secret-value",
    code: "X-Amz-Signature=listcodeurl",
  } as const;
  const FN = {
    FunctionName: "resize",
    FunctionArn: "arn:aws:lambda:us-east-1:123456789012:function:resize",
    Runtime: "nodejs20.x",
    Handler: "index.handler",
    MemorySize: 512,
    Timeout: 30,
    LastModified: "2026-11-01T10:00:00.000+0000",
    Description: "Resizes images",
    TracingConfig: { Mode: "Active" },
    EphemeralStorage: { Size: 512 },
    Layers: [{ Arn: "arn:aws:lambda:us-east-1:123456789012:layer:sharp:3", CodeSize: 9 }],
    Environment: {
      Variables: { STRIPE_KEY: SECRETS.env, A_FIRST: SECRETS.env },
      Error: { ErrorCode: "KMSAccessDenied", Message: SECRETS.envError },
    },
    ImageConfigResponse: {
      ImageConfig: { Command: [SECRETS.image], EntryPoint: [SECRETS.image] },
      Error: { Message: SECRETS.imageError },
    },
    SomeFutureField: SECRETS.unlisted,
    Code: { Location: `https://example.invalid/?${SECRETS.code}` },
  };

  it("keeps the AWS field names the gateway reads, and environment variable names only", async () => {
    cli({ stdout: JSON.stringify({ Functions: [FN, { FunctionName: "bare" }] }) });
    expect(await tools.callJson("aws_lambda_list", {})).toEqual({
      Functions: [
        {
          FunctionName: "resize",
          FunctionArn: "arn:aws:lambda:us-east-1:123456789012:function:resize",
          Runtime: "nodejs20.x",
          Handler: "index.handler",
          MemorySize: 512,
          Timeout: 30,
          LastModified: "2026-11-01T10:00:00.000+0000",
          Description: "Resizes images",
          TracingConfig: { Mode: "Active" },
          EphemeralStorage: { Size: 512 },
          Layers: [{ Arn: "arn:aws:lambda:us-east-1:123456789012:layer:sharp:3" }],
          EnvironmentVariableNames: ["A_FIRST", "STRIPE_KEY"],
        },
        { FunctionName: "bare", Layers: [], EnvironmentVariableNames: [] },
      ],
    });
  });

  it("never surfaces a secret from any excluded field", async () => {
    cli({ stdout: JSON.stringify({ Functions: [FN] }) });
    const text = JSON.stringify(await tools.callJson("aws_lambda_list", {}));
    for (const leaked of Object.values(SECRETS)) expect(text).not.toContain(leaked);
  });

  it("keeps the paging marker and drops an entry that names no function", async () => {
    cli({ stdout: JSON.stringify({ Functions: [{ Runtime: "x" }, "junk"], NextMarker: "m2" }) });
    expect(await tools.callJson("aws_lambda_list", {})).toEqual({
      Functions: [],
      NextMarker: "m2",
    });
  });

  it("never quotes a reply that is not JSON", async () => {
    cli({ stdout: `{"Functions":[{"Environment":{"Variables":{"K":"${SECRETS.env}"` });
    const err = await tools.call("aws_lambda_list", {}).catch((e: unknown) => e);
    expect((err as Error).message).toBe("invalid JSON from aws lambda list-functions");
  });
});

describe("aws_lambda_get", () => {
  const SECRET = "fake-secret-51NotARealSecretButShapedLikeOne";
  const OTHER_SECRET = "postgres://admin:hunter2@db.internal/prod";
  const REPLY = JSON.stringify({
    FunctionName: "resize",
    FunctionArn: "arn:aws:lambda:us-east-1:123456789012:function:resize",
    Runtime: "nodejs20.x",
    Role: "arn:aws:iam::123456789012:role/resize",
    Handler: "index.handler",
    CodeSize: 1024,
    Description: "Resizes images",
    Timeout: 30,
    MemorySize: 512,
    LastModified: "2026-11-01T10:00:00.000+0000",
    CodeSha256: "abc=",
    Version: "$LATEST",
    KMSKeyArn: "arn:aws:kms:us-east-1:123456789012:key/k1",
    TracingConfig: { Mode: "PassThrough" },
    RevisionId: "r1",
    Layers: [{ Arn: "arn:aws:lambda:us-east-1:123456789012:layer:sharp:3", CodeSize: 9 }],
    State: "Active",
    LastUpdateStatus: "Successful",
    PackageType: "Zip",
    Architectures: ["arm64"],
    EphemeralStorage: { Size: 512 },
    Environment: {
      Variables: { STRIPE_KEY: SECRET, DATABASE_URL: OTHER_SECRET },
      Error: { ErrorCode: "KMSAccessDenied", Message: `could not decrypt ${SECRET}` },
    },
    ImageConfigResponse: { ImageConfig: { Command: [SECRET] }, Error: { Message: SECRET } },
    // Not part of get-function-configuration's reply, but get-function's: never passed through.
    Code: {
      Location: "https://awslambda-us-east-1-tasks.s3.amazonaws.com/presigned?X-Amz-Signature=s",
    },
  });

  it("runs get-function-configuration for exactly that function and projects the allow-list", async () => {
    const stub = cli({ stdout: REPLY });
    expect(await tools.callJson("aws_lambda_get", { functionName: "resize" })).toEqual({
      functionName: "resize",
      functionArn: "arn:aws:lambda:us-east-1:123456789012:function:resize",
      runtime: "nodejs20.x",
      handler: "index.handler",
      role: "arn:aws:iam::123456789012:role/resize",
      description: "Resizes images",
      memorySize: 512,
      timeout: 30,
      codeSize: 1024,
      codeSha256: "abc=",
      version: "$LATEST",
      lastModified: "2026-11-01T10:00:00.000+0000",
      revisionId: "r1",
      packageType: "Zip",
      architectures: ["arm64"],
      state: "Active",
      lastUpdateStatus: "Successful",
      kmsKeyArn: "arn:aws:kms:us-east-1:123456789012:key/k1",
      tracingMode: "PassThrough",
      ephemeralStorageSize: 512,
      layers: ["arn:aws:lambda:us-east-1:123456789012:layer:sharp:3"],
      environmentVariableNames: ["DATABASE_URL", "STRIPE_KEY"],
    });
    expect(stub.calls.map((c) => c.command)).toEqual([
      [
        "aws",
        "lambda",
        "get-function-configuration",
        "--function-name",
        "resize",
        "--output",
        "json",
      ],
    ]);
  });

  it("never surfaces an environment value, an image config or a code URL anywhere in the answer", async () => {
    cli({ stdout: REPLY });
    const text = JSON.stringify(await tools.callJson("aws_lambda_get", { functionName: "resize" }));
    for (const leaked of [SECRET, OTHER_SECRET, "hunter2", "presigned", "X-Amz-Signature"]) {
      expect(text).not.toContain(leaked);
    }
  });

  it("never quotes the reply back when it is not JSON", async () => {
    cli({ stdout: `{"Environment":{"Variables":{"STRIPE_KEY":"${SECRET}"` });
    const err = await tools
      .call("aws_lambda_get", { functionName: "resize" })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("invalid JSON from aws lambda get-function-configuration");
  });

  it("a failing call reports aws's exit code and stderr, never the stdout it printed", async () => {
    cli({ exitCode: 254, stdout: SECRET, stderr: "ResourceNotFoundException: Function not found" });
    const err = await tools
      .call("aws_lambda_get", { functionName: "resize" })
      .catch((e: unknown) => e);
    expect((err as Error).message).toBe(
      "aws exited 254: ResourceNotFoundException: Function not found",
    );
    expect((err as Error).message).not.toContain(SECRET);
  });

  it("a reply with no FunctionName is refused without quoting it", async () => {
    cli({ stdout: JSON.stringify({ Environment: { Variables: { K: SECRET } } }) });
    const err = await tools
      .call("aws_lambda_get", { functionName: "resize" })
      .catch((e: unknown) => e);
    expect((err as Error).message).toBe(
      "unexpected reply from aws lambda get-function-configuration",
    );
  });

  it("keeps a function with no environment, layers or optional fields to what it has", async () => {
    cli({ stdout: JSON.stringify({ FunctionName: "f", PackageType: "Image" }) });
    expect(await tools.callJson("aws_lambda_get", { functionName: "f" })).toEqual({
      functionName: "f",
      packageType: "Image",
      layers: [],
      environmentVariableNames: [],
    });
  });

  it("accepts a name, a qualified name, a partial ARN and a full ARN", async () => {
    for (const functionName of [
      "resize",
      "resize:prod",
      "resize:$LATEST",
      "123456789012:function:resize",
      "arn:aws:lambda:us-east-1:123456789012:function:resize",
      "arn:aws-us-gov:lambda:us-gov-west-1:123456789012:function:resize:7",
    ]) {
      const stub = cli({ stdout: REPLY });
      await tools.call("aws_lambda_get", { functionName });
      expect(stub.calls[0]?.command[4]).toBe(functionName);
    }
  });

  it("refuses anything that is not one function name or ARN before spawning", async () => {
    const stub = cli({ stdout: REPLY });
    for (const [functionName, refusal] of [
      ["--profile=x", 'must not start with "-"'],
      ["file:///etc/passwd", 'must not start with "file://"'],
      ["https://example.invalid/f", 'must not start with "https://"'],
      ["a b", "not a Lambda function name or ARN"],
      ["fn,other", "not a Lambda function name or ARN"],
      ["x".repeat(65), "not a Lambda function name or ARN"],
      ["arn:aws:s3:::bucket", "not a Lambda function name or ARN"],
      ["resize:", "not a Lambda function name or ARN"],
      ["resize:a:b", "not a Lambda function name or ARN"],
      ["123456789012:function:", "not a Lambda function name or ARN"],
      ["12345678901:function:resize", "not a Lambda function name or ARN"],
      ["arn:aws:lambda:us-east-1:123:function:resize", "not a Lambda function name or ARN"],
      ["resize:v".padEnd(140, "x"), "not a Lambda function name or ARN"],
    ] as const) {
      await expect(tools.call("aws_lambda_get", { functionName })).rejects.toThrow(
        refusalSaying(refusal),
      );
    }
    expect(stub.calls).toEqual([]);
  });
});
