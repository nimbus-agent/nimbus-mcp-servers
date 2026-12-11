import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  refusalSaying,
  type SpawnStub,
  type StandaloneCapture,
  stubSpawn,
  withEnv,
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

const OK_COMMANDS: readonly {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly argv: readonly string[];
}[] = [
  {
    tool: "aws_ecs_service_update",
    args: { cluster: "c1", service: "api", taskDefinition: "api:7" },
    argv: [
      "aws",
      "ecs",
      "update-service",
      "--cluster",
      "c1",
      "--service",
      "api",
      "--task-definition",
      "api:7",
      "--force-new-deployment",
    ],
  },
  {
    tool: "aws_ec2_instance_stop",
    args: { instanceIds: "i-1 i-2" },
    argv: ["aws", "ec2", "stop-instances", "--instance-ids", "i-1 i-2"],
  },
  {
    tool: "aws_ec2_instance_start",
    args: { instanceIds: "i-1" },
    argv: ["aws", "ec2", "start-instances", "--instance-ids", "i-1"],
  },
];

describe("aws mutating tools", () => {
  for (const { tool, args, argv } of OK_COMMANDS) {
    it(`${tool} runs exactly its aws command and reports ok`, async () => {
      const stub = cli({ stdout: "" });
      expect(await tools.callJson(tool, args)).toEqual({ ok: true });
      expect(stub.calls.map((c) => c.command)).toEqual([[...argv]]);
    });

    it(`${tool} throws aws's exit code and stderr`, async () => {
      cli({ exitCode: 254, stderr: "AccessDenied" });
      await expect(tools.call(tool, args)).rejects.toThrow("aws exited 254: AccessDenied");
    });
  }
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

describe("aws refuses a value the CLI would load from a file or a URL, before aws runs", () => {
  // The AWS CLI replaces a parameter written file://<path> or fileb://<path> by that file, and v1
  // fetches an http(s) URL the same way; an error naming the value it rejects can then quote
  // what it read back to the caller.
  const CASES: readonly (readonly [string, Record<string, unknown>, string])[] = [
    ["aws_ecs_service_list", { cluster: "file:///etc/hosts" }, 'must not start with "file://"'],
    [
      "aws_ecs_service_update",
      { cluster: "c1", service: "fileb://C:/Users/me/.aws/credentials", taskDefinition: "api:7" },
      'must not start with "fileb://"',
    ],
    [
      "aws_lambda_invoke",
      { functionName: "http://169.254.169.254/latest/meta-data/iam/security-credentials/" },
      'must not start with "http://"',
    ],
    [
      "aws_ec2_instance_stop",
      { instanceIds: "https://example.invalid/i" },
      'must not start with "https://"',
    ],
    [
      "aws_ecs_service_update",
      { cluster: "c1", service: "api", taskDefinition: "Body@=file:///etc/hosts" },
      'must not contain "@="',
    ],
    ["aws_ec2_instance_start", { instanceIds: "--dry-run" }, 'must not start with "-"'],
  ];

  for (const [tool, args, refusal] of CASES) {
    it(`${tool} refuses ${JSON.stringify(args)}`, async () => {
      const stub = cli({ stdout: "" });
      await expect(tools.call(tool, args)).rejects.toThrow(refusalSaying(refusal));
      expect(stub.calls).toEqual([]);
    });
  }
});

describe("aws list tools", () => {
  it("aws_ecs_service_list asks for JSON output and returns it", async () => {
    const stub = cli({ stdout: '{"serviceArns":["arn:a"]}' });
    expect(await tools.callJson("aws_ecs_service_list", { cluster: "c1" })).toEqual({
      serviceArns: ["arn:a"],
    });
    expect(stub.calls[0]?.command).toEqual([
      "aws",
      "ecs",
      "list-services",
      "--cluster",
      "c1",
      "--output",
      "json",
    ]);
  });

  it("an empty answer is reported as an empty object", async () => {
    cli({ stdout: "" });
    expect(await tools.callJson("aws_lambda_list", {})).toEqual({});
  });

  it("throws aws's exit code and stderr", async () => {
    cli({ exitCode: 253, stderr: "no credentials" });
    await expect(tools.call("aws_lambda_list", {})).rejects.toThrow(
      "aws exited 253: no credentials",
    );
  });

  it("hands aws the credentials, region and profile trimmed of surrounding whitespace", async () => {
    const stub = cli({ stdout: "{}" });
    await withEnv(
      {
        AWS_ACCESS_KEY_ID: " AKIATEST\n",
        AWS_SECRET_ACCESS_KEY: "\tsecret ",
        AWS_DEFAULT_REGION: " eu-west-1 ",
        AWS_PROFILE: " prod ",
      },
      async () => {
        await tools.call("aws_lambda_list", {});
      },
    );
    const env = stub.calls[0]?.env ?? {};
    expect([
      env["AWS_ACCESS_KEY_ID"],
      env["AWS_SECRET_ACCESS_KEY"],
      env["AWS_DEFAULT_REGION"],
      env["AWS_PROFILE"],
    ]).toEqual(["AKIATEST", "secret", "eu-west-1", "prod"]);
  });
});

describe("the EC2 actions are gated writes (standalone mode)", () => {
  /** Register in standalone mode for a client that can (or cannot) prompt, with i-1 in scope. */
  async function standalone(elicitation: boolean): Promise<StandaloneCapture> {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    let captured: StandaloneCapture | undefined;
    await withEnv(
      { NIMBUS_MCP_AWS_WRITE_SCOPE: "instance:i-1", NIMBUS_MCP_AUDIT_LOG: undefined },
      () => {
        captured = captureStandaloneTools(registerAwsTools, { elicitation });
      },
    );
    if (captured === undefined) throw new Error("registration did not run");
    return captured;
  }

  for (const [tool, action] of [
    ["aws_ec2_instance_stop", "aws.ec2.instance.stop"],
    ["aws_ec2_instance_start", "aws.ec2.instance.start"],
  ] as const) {
    it(`${tool} is not offered at all to a client that cannot prompt a human`, async () => {
      const names = (await standalone(false)).tools.names();
      expect(names).not.toContain(tool);
      expect(names).toContain("aws_lambda_list");
    });

    it(`${tool} runs on an in-scope instance only after the human approved it`, async () => {
      const { tools: gated, prompts } = await standalone(true);
      const stub = cli({ stdout: "" });
      expect(await gated.callJson(tool, { instanceIds: "i-1" })).toEqual({ ok: true });
      expect(stub.calls).toHaveLength(1);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain(action);
    });

    it(`${tool} refuses an out-of-scope instance without prompting or running aws`, async () => {
      const { tools: gated, prompts } = await standalone(true);
      const stub = cli({ stdout: "" });
      expect(await gated.callJson(tool, { instanceIds: "i-2" })).toEqual({
        ok: false,
        error: "out of scope: instance:i-2 is not in NIMBUS_MCP_AWS_WRITE_SCOPE",
      });
      expect(prompts).toEqual([]);
      expect(stub.calls).toEqual([]);
    });
  }
});

describe("aws_ec2_instance_get", () => {
  const ID = "i-0123456789abcdef0";
  const REPLY = JSON.stringify({
    Reservations: [
      {
        Instances: [
          {
            InstanceId: ID,
            InstanceType: "t3.nano",
            LaunchTime: "2022-11-15T10:48:59+00:00",
            State: { Code: 16, Name: "running" },
            IamInstanceProfile: { Arn: "arn:aws:iam::1:instance-profile/web", Id: "AIPA" },
            Tags: [{ Key: "Name", Value: "web-1" }],
          },
        ],
      },
    ],
  });

  it("describes exactly that instance and projects the documented fields", async () => {
    const stub = cli({ stdout: REPLY });
    expect(await tools.callJson("aws_ec2_instance_get", { instanceId: ID })).toEqual({
      instanceId: ID,
      state: "running",
      instanceType: "t3.nano",
      launchTime: "2022-11-15T10:48:59+00:00",
      tags: [{ key: "Name", value: "web-1" }],
      iamProfileArn: "arn:aws:iam::1:instance-profile/web",
    });
    expect(stub.calls.map((c) => c.command)).toEqual([
      ["aws", "ec2", "describe-instances", "--instance-ids", ID, "--output", "json"],
    ]);
  });

  it("an empty reservation list is 'instance not found'", async () => {
    cli({ stdout: '{"Reservations":[]}' });
    await expect(tools.call("aws_ec2_instance_get", { instanceId: ID })).rejects.toThrow(
      "instance not found",
    );
  });

  it("InvalidInstanceID.NotFound is 'instance not found'; other failures pass through", async () => {
    cli({ exitCode: 254, stderr: "An error occurred (InvalidInstanceID.NotFound)" });
    await expect(tools.call("aws_ec2_instance_get", { instanceId: ID })).rejects.toThrow(
      "instance not found",
    );
    cli({ exitCode: 254, stderr: "UnauthorizedOperation" });
    await expect(tools.call("aws_ec2_instance_get", { instanceId: ID })).rejects.toThrow(
      "UnauthorizedOperation",
    );
  });

  it("refuses anything but one instance id before spawning", async () => {
    const stub = cli({ stdout: REPLY });
    for (const bad of [
      "i-123",
      `${ID},${ID}`,
      "--profile=x",
      "file:///etc/passwd",
      ID.toUpperCase(),
    ]) {
      await expect(tools.call("aws_ec2_instance_get", { instanceId: bad })).rejects.toThrow();
    }
    expect(stub.calls).toEqual([]);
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

describe("aws_ecs_service_get", () => {
  const ARGS = { cluster: "prod", service: "web" };
  const FOUND = JSON.stringify({
    services: [
      {
        serviceName: "web",
        status: "ACTIVE",
        desiredCount: 3,
        runningCount: 2,
        taskDefinition: "arn:aws:ecs:us-east-1:1:task-definition/web:7",
        launchType: "FARGATE",
        deployments: [{ id: "dropped" }],
      },
    ],
    failures: [],
  });

  it("describes exactly that service and projects only the documented fields", async () => {
    const stub = cli({ stdout: FOUND });
    expect(await tools.callJson("aws_ecs_service_get", ARGS)).toEqual({
      serviceName: "web",
      status: "ACTIVE",
      desiredCount: 3,
      runningCount: 2,
      taskDefinition: "arn:aws:ecs:us-east-1:1:task-definition/web:7",
      launchType: "FARGATE",
    });
    expect(stub.calls.map((c) => c.command)).toEqual([
      [
        "aws",
        "ecs",
        "describe-services",
        "--cluster",
        "prod",
        "--services",
        "web",
        "--output",
        "json",
      ],
    ]);
  });

  it("keeps only the fields present (a service without launchType stays without it)", async () => {
    cli({ stdout: JSON.stringify({ services: [{ serviceName: "web", status: "INACTIVE" }] }) });
    expect(await tools.callJson("aws_ecs_service_get", ARGS)).toEqual({
      serviceName: "web",
      status: "INACTIVE",
    });
  });

  it("a service in failures with an empty services array is 'service not found'", async () => {
    cli({
      stdout: JSON.stringify({
        services: [],
        failures: [{ arn: "arn:aws:ecs:us-east-1:1:service/prod/web", reason: "MISSING" }],
      }),
    });
    await expect(tools.call("aws_ecs_service_get", ARGS)).rejects.toThrow("service not found");
  });

  it("an empty services array with no failures is 'service not found' too", async () => {
    cli({ stdout: JSON.stringify({ services: [] }) });
    await expect(tools.call("aws_ecs_service_get", ARGS)).rejects.toThrow("service not found");
    cli({ stdout: "{}" });
    await expect(tools.call("aws_ecs_service_get", ARGS)).rejects.toThrow("service not found");
  });

  it("other CLI failures pass through", async () => {
    cli({ exitCode: 254, stderr: "ClusterNotFoundException" });
    await expect(tools.call("aws_ecs_service_get", ARGS)).rejects.toThrow(
      "ClusterNotFoundException",
    );
  });

  it("refuses flag-like, file:// and control values before spawning", async () => {
    const stub = cli({ stdout: FOUND });
    for (const bad of [
      { cluster: "--profile=x", service: "web" },
      { cluster: "prod", service: "--region=x" },
      { cluster: "file:///etc/passwd", service: "web" },
      { cluster: "prod", service: "web\nx" },
    ]) {
      await expect(tools.call("aws_ecs_service_get", bad)).rejects.toThrow();
    }
    expect(stub.calls).toEqual([]);
  });
});
