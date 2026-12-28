/** Listing, reading and discarding change sets. */

import { strings } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { runCliCode } from "../../../../shared/run-cli-json.ts";
import { awsEnv, awsOk, parseObject, str } from "./aws-cli.ts";
import { CHANGESET_REPLY_MAX_BYTES, collectChanges } from "./change-set-changes.ts";
import { cleanupChangeSet } from "./change-set-stack.ts";
import { changeSetNameOf } from "./cloudformation-inputs.ts";

/**
 * The exact shape of a change set name this connector makes (`nimbus-<template sha256>-<12 hex>`).
 * Discard requires all of it, not a `nimbus-` prefix: a person's own `nimbus-prod-hotfix` change
 * set must not be deletable through a tool that says it deletes only its own.
 */
const NIMBUS_CHANGE_SET_NAME = /^nimbus-[0-9a-f]{64}-[0-9a-f]{12}$/;

export function discardProblem(changeSetId: string): string | undefined {
  return NIMBUS_CHANGE_SET_NAME.test(changeSetNameOf(changeSetId))
    ? undefined
    : "only a change set this connector made (nimbus-<template sha256>-<12 hex>) can be discarded";
}

export async function describeChangeSetOrMissing(
  changeSetId: string,
): Promise<Record<string, unknown> | undefined> {
  const r = await runCliCode(
    [
      "aws",
      "cloudformation",
      "describe-change-set",
      "--change-set-name",
      changeSetId,
      "--output",
      "json",
    ],
    awsEnv(),
  );
  if (r.code !== 0) {
    if (/ChangeSetNotFound|does not exist/.test(r.stderr)) return undefined;
    throw new Error(`aws exited ${String(r.code)}: ${r.stderr.slice(0, 500)}`);
  }
  return parseObject(r.stdout, "describe-change-set");
}

export async function changeSetDiscard(p: {
  stackName: string;
  changeSetId: string;
}): Promise<ReturnType<typeof jsonResult>> {
  const bad = discardProblem(p.changeSetId);
  if (bad !== undefined) throw new Error(bad);
  const d = await describeChangeSetOrMissing(p.changeSetId);
  if (d !== undefined && str(d["StackName"]) !== p.stackName) {
    throw new Error("change set belongs to a different stack");
  }
  // Not found: nothing of ours to remove, so the empty-shell deletion is NOT attempted either. It
  // runs only after THIS call deleted a change set that belongs to the stack. (Bound: between
  // list-change-sets and delete-stack another change set could be added; README.)
  if (d === undefined)
    return jsonResult({ ok: true, changeSetDeleted: false, stackDeleted: false });
  const done = await cleanupChangeSet(p.stackName, p.changeSetId, false);
  return jsonResult({ ok: true, ...done });
}

/** Longest status reason a change-set read carries: AWS's text, which may quote the template. */
const STATUS_REASON_MAX = 500;

/** Most change sets one list answer carries. */
const CHANGESETS_LIST_MAX = 100;

function reasonOf(v: unknown): string | null {
  const s = str(v);
  return s === undefined ? null : s.slice(0, STATUS_REASON_MAX);
}

/**
 * One page of `aws cloudformation list-change-sets --stack-name <s>`
 * (https://docs.aws.amazon.com/cli/latest/reference/cloudformation/list-change-sets.html):
 * `--no-paginate` so the CLI returns the first API page and not every page, at most 100 entries of
 * it, and `more` when AWS had another page or this one was cut. Each summary is its name, ARN,
 * status, execution status, capped status reason and creation time.
 */
export async function changeSetsList(stackName: string): Promise<ReturnType<typeof jsonResult>> {
  const d = parseObject(
    await awsOk([
      "cloudformation",
      "list-change-sets",
      "--stack-name",
      stackName,
      "--no-paginate",
      "--output",
      "json",
    ]),
    "list-change-sets",
  );
  const summaries = Array.isArray(d["Summaries"]) ? d["Summaries"] : [];
  const changeSets = summaries
    .filter((s): s is Record<string, unknown> => typeof s === "object" && s !== null)
    .slice(0, CHANGESETS_LIST_MAX)
    .map((s) => ({
      changeSetName: str(s["ChangeSetName"]) ?? null,
      changeSetId: str(s["ChangeSetId"]) ?? null,
      status: str(s["Status"]) ?? null,
      executionStatus: str(s["ExecutionStatus"]) ?? null,
      statusReason: reasonOf(s["StatusReason"]),
      creationTime: str(s["CreationTime"]) ?? null,
    }));
  const token = str(d["NextToken"]);
  const more = (token !== undefined && token !== "") || summaries.length > CHANGESETS_LIST_MAX;
  return jsonResult({ stackName, changeSets, more });
}

/**
 * `aws cloudformation describe-change-set --stack-name <s> --change-set-name <name or ARN>`
 * (https://docs.aws.amazon.com/cli/latest/reference/cloudformation/describe-change-set.html), every
 * page of changes followed as the prepare tool follows them, with its bounds. `Parameters` are
 * reduced to their keys: a value can be a secret (a NoEcho parameter is masked by AWS, but a
 * parameter that should have been NoEcho is not).
 */
export async function changeSetGet(p: {
  stackName: string;
  changeSetName: string;
}): Promise<ReturnType<typeof jsonResult>> {
  const describe = async (nextToken?: string): Promise<string> => {
    const r = await runCliCode(
      [
        "aws",
        "cloudformation",
        "describe-change-set",
        "--stack-name",
        p.stackName,
        "--change-set-name",
        p.changeSetName,
        ...(nextToken === undefined ? [] : ["--next-token", nextToken]),
        "--output",
        "json",
      ],
      awsEnv(),
    );
    if (r.code !== 0) {
      if (/ChangeSetNotFound/.test(r.stderr)) throw new Error("change set not found");
      throw new Error(`aws exited ${String(r.code)}: ${r.stderr.slice(0, 500)}`);
    }
    return r.stdout;
  };
  const d = parseObject(await describe(), "describe-change-set");
  // A change set named by ARN identifies its stack itself, and AWS may then ignore --stack-name:
  // the reply must name the stack the caller asked about (by name or by stack ARN), else it is
  // refused, so a read scoped to one stack never answers for another.
  if (p.stackName !== str(d["StackName"]) && p.stackName !== str(d["StackId"])) {
    throw new Error(`change set belongs to a different stack, not ${p.stackName}`);
  }
  const changes = await collectChanges(d, describe);
  const parameterKeys = (Array.isArray(d["Parameters"]) ? d["Parameters"] : [])
    .flatMap((x: unknown) => {
      const k =
        typeof x === "object" && x !== null
          ? str((x as Record<string, unknown>)["ParameterKey"])
          : undefined;
      return k === undefined ? [] : [k];
    })
    .sort((a, b) => a.localeCompare(b));
  const reply = {
    changeSetName: str(d["ChangeSetName"]) ?? null,
    changeSetId: str(d["ChangeSetId"]) ?? null,
    stackName: str(d["StackName"]) ?? null,
    status: str(d["Status"]) ?? null,
    executionStatus: str(d["ExecutionStatus"]) ?? null,
    statusReason: reasonOf(d["StatusReason"]),
    creationTime: str(d["CreationTime"]) ?? null,
    capabilities: strings(d["Capabilities"]),
    parameterKeys,
    changes,
  };
  if (Buffer.byteLength(JSON.stringify(reply), "utf8") > CHANGESET_REPLY_MAX_BYTES) {
    throw new Error("change set too large");
  }
  return jsonResult(reply);
}
