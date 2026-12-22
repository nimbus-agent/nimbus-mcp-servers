// Creating the change set a CloudFormation deploy is bound to.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CapturedTools,
  captureTools,
  refusalSaying,
  type ScriptedReply,
  type SpawnStub,
  stubSpawnScript,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { iacTimeHooks, registerIacTools } from "../src/tools.ts";
import {
  arnOf,
  awsReply,
  ENV_KEYS,
  newWorld,
  type Reply,
  realHooks,
  rowOf,
  sha,
  subs,
  TEMPLATE,
  type World,
} from "./iac-fixtures.ts";

let spawn: SpawnStub | undefined;
let planDir = "";
let scratchDir = "";
let workDir = "";
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  resetConnectorModeForTests();
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  planDir = mkdtempSync(join(tmpdir(), "nimbus-iac-plans-"));
  scratchDir = mkdtempSync(join(tmpdir(), "nimbus-iac-scratch-"));
  workDir = mkdtempSync(join(tmpdir(), "nimbus-iac-work-"));
  process.env["NIMBUS_IAC_PLAN_DIR"] = planDir;
  process.env["NIMBUS_CONNECTOR_SCRATCH_DIR"] = scratchDir;
  // An empty PATH directory: whether aws is a batch file on this machine is not under test.
  process.env["PATH"] = workDir;
  // Time never really passes in a poll test.
  let clock = 0;
  iacTimeHooks.now = () => clock;
  iacTimeHooks.sleep = (ms) => {
    clock += ms;
    return Promise.resolve();
  };
});

afterEach(() => {
  spawn?.restore();
  spawn = undefined;
  iacTimeHooks.now = realHooks.now;
  iacTimeHooks.sleep = realHooks.sleep;
  for (const k of ENV_KEYS) {
    const v = savedEnv[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const d of [planDir, scratchDir, workDir]) rmSync(d, { recursive: true, force: true });
  resetConnectorModeForTests();
});

function script(
  fn: (command: readonly string[], env: Record<string, string | undefined>) => ScriptedReply,
): SpawnStub {
  spawn?.restore();
  spawn = stubSpawnScript(fn);
  return spawn;
}

const aws = (w: World): SpawnStub => script(awsReply(w));

describe("iac cloudformation (gateway mode)", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerIacTools);
  });

  const create = (extra: Reply = {}): Promise<unknown> =>
    tools.callJson("iac_cloudformation_changeset_create", {
      stackName: "web",
      templateBody: TEMPLATE,
      ...extra,
    });

  for (const [label, status, type] of [
    ["a missing stack", undefined, "CREATE"],
    ["REVIEW_IN_PROGRESS", "REVIEW_IN_PROGRESS", "CREATE"],
    ["DELETE_COMPLETE", "DELETE_COMPLETE", "CREATE"],
    ["CREATE_COMPLETE", "CREATE_COMPLETE", "UPDATE"],
  ] as const) {
    it(`create chooses ${type} for ${label}`, async () => {
      const stub = aws(newWorld(status === undefined ? {} : { stackStatus: status }));
      const r = (await create()) as { changeSetType: string };
      expect(r.changeSetType).toBe(type);
      const argv = stub.calls[1]?.command ?? [];
      expect(argv[argv.indexOf("--change-set-type") + 1]).toBe(type);
    });
  }

  it("create runs the exact commands, hands the template as file://, and binds the name to its hash", async () => {
    const w = newWorld({
      stackStatus: "CREATE_COMPLETE",
      csReplies: [
        { Status: "CREATE_PENDING" },
        {
          Status: "CREATE_COMPLETE",
          Changes: [
            rowOf("Bucket", { ResourceType: "AWS::S3::Bucket", Replacement: "False", Scope: [] }),
          ],
        },
      ],
    });
    const stub = aws(w);
    const r = (await create({ capabilities: ["CAPABILITY_IAM", "CAPABILITY_NAMED_IAM"] })) as {
      changeSetId: string;
      changeSetName: string;
      templateSha256: string;
      capabilities: string[];
      changes: unknown[];
    };
    expect(r.templateSha256).toBe(sha(TEMPLATE));
    expect(r.changeSetName).toMatch(new RegExp(`^nimbus-${sha(TEMPLATE)}-[0-9a-f]{12}$`));
    expect(r.changeSetId).toBe(arnOf(r.changeSetName));
    expect(r.capabilities).toEqual(["CAPABILITY_IAM", "CAPABILITY_NAMED_IAM"]);
    expect(r.changes).toEqual([
      {
        action: "Add",
        logicalId: "Bucket",
        resourceType: "AWS::S3::Bucket",
        replacement: "False",
        scope: [],
      },
    ]);
    const cmds = stub.calls.map((c) => c.command);
    expect(cmds[0]).toEqual([
      "aws",
      "cloudformation",
      "describe-stacks",
      "--stack-name",
      "web",
      "--output",
      "json",
    ]);
    const made = cmds[1] ?? [];
    expect(made.slice(0, 9)).toEqual([
      "aws",
      "cloudformation",
      "create-change-set",
      "--stack-name",
      "web",
      "--change-set-name",
      r.changeSetName,
      "--change-set-type",
      "UPDATE",
    ]);
    expect(made[9]).toBe("--template-body");
    expect(made[10]?.startsWith("file://")).toBe(true);
    expect(made.slice(11)).toEqual([
      "--capabilities",
      "CAPABILITY_IAM",
      "CAPABILITY_NAMED_IAM",
      "--output",
      "json",
    ]);
    expect(cmds[2]).toEqual([
      "aws",
      "cloudformation",
      "describe-change-set",
      "--change-set-name",
      r.changeSetId,
      "--output",
      "json",
    ]);
    // Polled twice (pending, then complete); the UTF-8 env is set on every aws call.
    expect(subs(stub)).toEqual([
      "describe-stacks",
      "create-change-set",
      "describe-change-set",
      "describe-change-set",
    ]);
    for (const c of stub.calls) {
      expect(c.env["AWS_CLI_FILE_ENCODING"]).toBe("UTF-8");
      expect(c.env["PYTHONUTF8"]).toBe("1");
    }
    expect(w.templatesSeen).toEqual([TEMPLATE]);
    expect(readdirSync(scratchDir)).toEqual([]);
  });

  it("create hands a non-ASCII, YAML-marker template over unchanged", async () => {
    const tpl = `---\nDescription: "Árvore ${"x".repeat(1100)}"\nResources: {}\n`;
    const w = newWorld();
    aws(w);
    await tools.call("iac_cloudformation_changeset_create", {
      stackName: "web",
      templateBody: tpl,
    });
    expect(w.templatesSeen).toEqual([tpl]);
  });

  it("create cleans up (delete-change-set, then a stack check) when the change set FAILED, and throws the reason", async () => {
    const w = newWorld({
      csReplies: [
        { Status: "FAILED", StatusReason: "The submitted information didn't contain changes" },
      ],
    });
    const stub = aws(w);
    await expect(create()).rejects.toThrow(
      "change set FAILED: The submitted information didn't contain changes",
    );
    expect(subs(stub)).toEqual([
      "describe-stacks",
      "create-change-set",
      "describe-change-set",
      "delete-change-set",
      "describe-stacks",
    ]);
    expect(stub.calls[3]?.command).toEqual([
      "aws",
      "cloudformation",
      "delete-change-set",
      "--change-set-name",
      arnOf(
        (stub.calls[1]?.command ?? [])[
          (stub.calls[1]?.command ?? []).indexOf("--change-set-name") + 1
        ] ?? "",
      ),
    ]);
  });

  it("create deletes the change set by name when the answer carries no Id, then throws", async () => {
    const stub = aws(newWorld({ createWithoutId: true }));
    await expect(create()).rejects.toThrow("unexpected reply from aws create-change-set");
    expect(subs(stub)).toEqual(["describe-stacks", "create-change-set", "delete-change-set"]);
    const created = stub.calls[1]?.command ?? [];
    const name = created[created.indexOf("--change-set-name") + 1];
    const stack = created[created.indexOf("--stack-name") + 1];
    expect(stub.calls[2]?.command).toEqual([
      "aws",
      "cloudformation",
      "delete-change-set",
      "--change-set-name",
      name ?? "",
      "--stack-name",
      stack ?? "",
    ]);
  });

  it("cleanup deletes the stack only when it is REVIEW_IN_PROGRESS with no change sets", async () => {
    for (const [status, summaries, deleted] of [
      ["REVIEW_IN_PROGRESS", [], true],
      ["REVIEW_IN_PROGRESS", [{ ChangeSetName: "other" }], false],
      ["CREATE_COMPLETE", [], false],
    ] as const) {
      const stub = aws(
        newWorld({
          stackStatus: status,
          summaries: [...summaries],
          csReplies: [{ Status: "FAILED", StatusReason: "x" }],
        }),
      );
      await expect(create()).rejects.toThrow("change set FAILED");
      expect(subs(stub).includes("delete-stack")).toBe(deleted);
      if (deleted) {
        expect(stub.calls.at(-1)?.command).toEqual([
          "aws",
          "cloudformation",
          "delete-stack",
          "--stack-name",
          "web",
        ]);
      }
    }
  });

  it("create cleans up and throws when the poll deadline passes", async () => {
    const stub = aws(newWorld({ csReplies: [{ Status: "CREATE_IN_PROGRESS" }] }));
    await expect(create()).rejects.toThrow("not ready within 120 seconds");
    expect(subs(stub)).toContain("delete-change-set");
  });

  it("create follows NextToken pages by --next-token", async () => {
    const stub = aws(
      newWorld({
        csReplies: [{ Status: "CREATE_COMPLETE", Changes: [rowOf("A")], NextToken: "t1" }],
        pages: {
          t1: { Changes: [rowOf("B")], NextToken: "t2" },
          t2: { Changes: [rowOf("C")] },
        },
      }),
    );
    const r = (await create()) as { changes: { logicalId: string }[] };
    expect(r.changes.map((c) => c.logicalId)).toEqual(["A", "B", "C"]);
    const tokens = stub.calls
      .filter((c) => c.command.includes("--next-token"))
      .map((c) => c.command[c.command.indexOf("--next-token") + 1]);
    expect(tokens).toEqual(["t1", "t2"]);
  });

  it("create refuses more than 500 changes, after cleanup", async () => {
    const changes = Array.from({ length: 501 }, (_, i) => rowOf(`R${String(i)}`));
    const stub = aws(newWorld({ csReplies: [{ Status: "CREATE_COMPLETE", Changes: changes }] }));
    await expect(create()).rejects.toThrow("change set too large");
    expect(subs(stub)).toContain("delete-change-set");
  });

  it("create refuses a reply over 256 KiB, after cleanup", async () => {
    const changes = Array.from({ length: 400 }, (_, i) =>
      rowOf(`R${String(i)}`, { PhysicalResourceId: "p".repeat(1000) }),
    );
    const stub = aws(newWorld({ csReplies: [{ Status: "CREATE_COMPLETE", Changes: changes }] }));
    await expect(create()).rejects.toThrow("change set too large");
    expect(subs(stub)).toContain("delete-change-set");
  });

  it("create refuses a repeated capability and bad input before spawning", async () => {
    const stub = aws(newWorld());
    await expect(create({ capabilities: ["CAPABILITY_IAM", "CAPABILITY_IAM"] })).rejects.toThrow(
      "capabilities must not repeat a value",
    );
    await expect(create({ capabilities: ["CAPABILITY_ADMIN"] })).rejects.toThrow();
    await expect(
      tools.call("iac_cloudformation_changeset_create", {
        stackName: "web",
        templateBody: "é".repeat(25_601),
      }),
    ).rejects.toThrow("must be at most 51200 bytes as UTF-8");
    await expect(
      tools.call("iac_cloudformation_changeset_create", {
        stackName: "web",
        templateBody: "x".repeat(51_201),
      }),
    ).rejects.toThrow("Too big: expected string to have <=51200 characters");
    await expect(
      tools.call("iac_cloudformation_changeset_create", {
        stackName: "file:///etc/hosts",
        templateBody: "{}",
      }),
    ).rejects.toThrow(refusalSaying('must not start with "file://"'));
    expect(stub.calls).toEqual([]);
  });

  it("create accepts a template of exactly 51,200 bytes", async () => {
    const tpl = `#${"é".repeat(25_599)}x`;
    expect(new TextEncoder().encode(tpl)).toHaveLength(51_200);
    const w = newWorld();
    aws(w);
    await tools.call("iac_cloudformation_changeset_create", {
      stackName: "web",
      templateBody: tpl,
    });
    expect(w.templatesSeen).toEqual([tpl]);
  });

  it("create removes its scratch directory when the CLI fails", async () => {
    script((cmd) =>
      cmd[2] === "create-change-set"
        ? { exitCode: 255, stderr: "AccessDenied" }
        : { exitCode: 254, stderr: "does not exist" },
    );
    await expect(create()).rejects.toThrow("aws exited 255: AccessDenied");
    expect(readdirSync(scratchDir)).toEqual([]);
  });
});
