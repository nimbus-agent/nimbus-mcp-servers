import { afterEach, describe, expect, it } from "bun:test";
import {
  captureTools,
  parseResult,
  refusalSaying,
  type SpawnStub,
  stubSpawn,
  stubSpawnScript,
} from "../../../scripts/connector-tool-harness.ts";
import { registerCloudwatchTools } from "../src/tools.ts";

function stubServer() {
  const tools: Record<string, (input: unknown) => Promise<unknown>> = {};
  return {
    server: (
      name: string,
      _desc: string,
      _schema: unknown,
      cb: (i: unknown) => Promise<unknown>,
    ) => {
      tools[name] = cb;
    },
    tools,
  };
}

describe("registerCloudwatchTools", () => {
  let spawn: SpawnStub | undefined;

  afterEach(() => {
    spawn?.restore();
  });

  it("registers exactly the expected tool names", () => {
    const { server, tools } = stubServer();
    // @ts-expect-error test mock
    registerCloudwatchTools(server);
    const expectedTools = ["cloudwatch_list", "cloudwatch_get", "cloudwatch_search"];
    for (const name of expectedTools) {
      expect(typeof tools[name]).toBe("function");
    }
    expect(Object.keys(tools)).toHaveLength(expectedTools.length);
  });

  it("cloudwatch_list calls aws cli and returns results", async () => {
    const { server, tools } = stubServer();
    // @ts-expect-error test mock
    registerCloudwatchTools(server);

    spawn = stubSpawn({
      stdout: JSON.stringify({
        logGroups: [{ logGroupName: "test-group-1", arn: "arn:aws:logs:..." }],
      }),
    });

    // @ts-expect-error test mock
    const result = parseResult(await tools["cloudwatch_list"]!({})) as {
      logGroups: { logGroupName: string }[];
    };
    expect(result.logGroups).toHaveLength(1);
    expect(result.logGroups[0]?.logGroupName).toBe("test-group-1");

    expect(spawn.calls).toHaveLength(1);
    expect(spawn.calls[0]?.command).toEqual([
      "aws",
      "logs",
      "describe-log-groups",
      "--limit",
      "50",
      "--output",
      "json",
    ]);
  });

  it("cloudwatch_list calls aws cli with prefix when provided", async () => {
    const { server, tools } = stubServer();
    // @ts-expect-error test mock
    registerCloudwatchTools(server);

    spawn = stubSpawn({
      stdout: JSON.stringify({
        logGroups: [{ logGroupName: "prefix-group-1", arn: "arn:aws:logs:..." }],
      }),
    });

    // @ts-expect-error test mock
    const result = parseResult(await tools["cloudwatch_list"]!({ prefix: "pref" })) as {
      logGroups: { logGroupName: string }[];
    };
    expect(result.logGroups).toHaveLength(1);
    expect(result.logGroups[0]?.logGroupName).toBe("prefix-group-1");

    expect(spawn.calls).toHaveLength(1);
    expect(spawn.calls[0]?.command).toEqual([
      "aws",
      "logs",
      "describe-log-groups",
      "--limit",
      "50",
      "--log-group-name-prefix",
      "pref",
      "--output",
      "json",
    ]);
  });

  it("cloudwatch_get calls aws cli and returns match + streams", async () => {
    const { server, tools } = stubServer();
    // @ts-expect-error test mock
    registerCloudwatchTools(server);

    spawn = stubSpawnScript((command) => {
      const groups = JSON.stringify({
        logGroups: [{ logGroupName: "exact-group-match", arn: "arn:aws:logs:match" }],
      });
      const streams = JSON.stringify({
        logStreams: [{ logStreamName: "stream-1" }, { logStreamName: "stream-2" }],
      });
      return { stdout: command.includes("describe-log-streams") ? streams : groups };
    });

    // @ts-expect-error test mock
    const result = parseResult(
      await tools["cloudwatch_get"]!({ logGroupName: "exact-group-match" }),
    ) as {
      logGroup: { logGroupName: string };
      streams: { logStreamName: string }[];
    };
    expect(result.logGroup.logGroupName).toBe("exact-group-match");
    expect(result.streams).toHaveLength(2);
    expect(result.streams[0]?.logStreamName).toBe("stream-1");

    expect(spawn.calls).toHaveLength(2);
    expect(spawn.calls[0]?.command).toEqual([
      "aws",
      "logs",
      "describe-log-groups",
      "--log-group-name-prefix",
      "exact-group-match",
      "--limit",
      "50",
      "--output",
      "json",
    ]);

    expect(spawn.calls[1]?.command).toEqual([
      "aws",
      "logs",
      "describe-log-streams",
      "--log-group-name",
      "exact-group-match",
      "--order-by",
      "LastEventTime",
      "--descending",
      "--limit",
      "50",
      "--output",
      "json",
    ]);
  });

  it("cloudwatch_get returns null logGroup if missing", async () => {
    const { server, tools } = stubServer();
    // @ts-expect-error test mock
    registerCloudwatchTools(server);

    spawn = stubSpawnScript((command) => {
      const groups = JSON.stringify({
        logGroups: [{ logGroupName: "other-group", arn: "arn:aws:logs:other" }],
      });
      const streams = JSON.stringify({
        logStreams: [],
      });
      return { stdout: command.includes("describe-log-streams") ? streams : groups };
    });

    // @ts-expect-error test mock
    const result = parseResult(
      await tools["cloudwatch_get"]!({ logGroupName: "exact-group-match" }),
    ) as {
      logGroup: null;
      streams: unknown[];
    };
    expect(result.logGroup).toBeNull();
    expect(result.streams).toEqual([]);
  });

  it("cloudwatch_search filters groups locally case-insensitively", async () => {
    const { server, tools } = stubServer();
    // @ts-expect-error test mock
    registerCloudwatchTools(server);

    spawn = stubSpawn({
      stdout: JSON.stringify({
        logGroups: [
          { logGroupName: "My-Test-Group" },
          { logGroupName: "another-test" },
          { logGroupName: "unrelated" },
        ],
      }),
    });

    // @ts-expect-error test mock
    const result = parseResult(await tools["cloudwatch_search"]!({ query: "TEST" })) as {
      matches: { logGroupName: string }[];
    };
    expect(result.matches).toHaveLength(2);
    expect(result.matches[0]?.logGroupName).toBe("My-Test-Group");
    expect(result.matches[1]?.logGroupName).toBe("another-test");
  });

  it("cloudwatch_search skips log-group entries that are not objects", async () => {
    const { server, tools } = stubServer();
    // @ts-expect-error test mock
    registerCloudwatchTools(server);

    spawn = stubSpawn({
      stdout: JSON.stringify({
        logGroups: [null, "api-logs", ["api-logs"], { logGroupName: "api-logs" }],
      }),
    });

    const result = parseResult(await tools["cloudwatch_search"]!({ query: "api" })) as {
      matches: unknown[];
    };
    expect(result.matches).toEqual([{ logGroupName: "api-logs" }]);
  });

  it("throws error on non-zero exit code", async () => {
    const { server, tools } = stubServer();
    // @ts-expect-error test mock
    registerCloudwatchTools(server);

    spawn = stubSpawn({ stdout: "", stderr: "AccessDeniedException", exitCode: 1 });

    await expect(tools["cloudwatch_list"]!({})).rejects.toThrow(
      "aws logs describe-log-groups failed: AccessDeniedException",
    );
  });

  it("handles empty string stdout", async () => {
    const { server, tools } = stubServer();
    // @ts-expect-error test mock
    registerCloudwatchTools(server);

    spawn = stubSpawn({ stdout: "" });

    // @ts-expect-error test mock
    const result = parseResult(await tools["cloudwatch_list"]!({})) as Record<string, never>;
    expect(result).toEqual({});
  });
});

describe("cloudwatch refuses a value the CLI would read from somewhere else, before aws runs", () => {
  // Through the harness, which parses every call against the tool's own schema the way the MCP
  // server does. The handlers above are called directly, past the schema, so they cannot show it.
  const CASES: readonly (readonly [string, Record<string, unknown>, string])[] = [
    ["cloudwatch_get", { logGroupName: "file:///etc/passwd" }, 'must not start with "file://"'],
    [
      "cloudwatch_list",
      { prefix: "fileb://C:/Users/me/.aws/credentials" },
      'must not start with "fileb://"',
    ],
    [
      "cloudwatch_get",
      { logGroupName: "--endpoint-url=https://attacker.example" },
      'must not start with "-"',
    ],
  ];

  for (const [tool, args, refusal] of CASES) {
    it(`${tool} refuses ${JSON.stringify(args)}`, async () => {
      const spawn = stubSpawn({ stdout: "{}" });
      try {
        await expect(captureTools(registerCloudwatchTools).call(tool, args)).rejects.toThrow(
          refusalSaying(refusal),
        );
        expect(spawn.calls).toEqual([]);
      } finally {
        spawn.restore();
      }
    });
  }
});
