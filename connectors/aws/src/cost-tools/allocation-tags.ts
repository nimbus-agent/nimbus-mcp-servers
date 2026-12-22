/** Cost-allocation tag keys: listing them, and activating or deactivating them. */
import { z } from "zod";
import { awsCliArg, isRecord } from "../../../../shared/cli-json-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { ceCostAllocationTag, cliPage } from "../cost-explorer.ts";
import {
  type AwsCostToolDeps,
  CE_CHARGE,
  COST_REGION,
  limit,
  NEXT_TOKEN_PAGING,
  pageArgs,
  withScratchJson,
} from "./cli.ts";

export function registerAllocationTagReads(deps: AwsCostToolDeps): void {
  const { reg } = deps;

  reg(
    "aws_cost_allocation_tag_list",
    `The account's cost-allocation tag keys (list-cost-allocation-tags), each {key, type, status, lastUpdatedDate, lastUsedDate}, as {items, nextCursor, skipped}. Only an Active key groups spend (aws_cost_list's groupBy TAG). ${CE_CHARGE}`,
    z.object({
      status: z.enum(["Active", "Inactive"]).optional(),
      type: z.enum(["AWSGenerated", "UserDefined"]).optional(),
      limit,
      cursor: awsCliArg.max(8192).optional(),
    }),
    async (p) =>
      jsonResult(
        cliPage(
          await deps.run([
            "ce",
            "list-cost-allocation-tags",
            ...COST_REGION,
            ...pageArgs(p.limit, p.cursor, NEXT_TOKEN_PAGING),
            ...(p.status === undefined ? [] : ["--status", p.status]),
            ...(p.type === undefined ? [] : ["--type", p.type]),
          ]),
          "CostAllocationTags",
          ceCostAllocationTag,
          "ce list-cost-allocation-tags",
          NEXT_TOKEN_PAGING.tokenKey,
        ),
      ),
  );
}

export function registerAllocationTagWrites(deps: AwsCostToolDeps): void {
  const { registerWriteTool } = deps;

  const tagStatuses = z
    .array(z.object({ key: awsCliArg.max(1024), status: z.enum(["Active", "Inactive"]) }))
    .min(1)
    .max(20)
    .refine((tags) => new Set(tags.map((t) => t.key)).size === tags.length, {
      message: "a tag key may appear once",
    });

  registerWriteTool(
    "aws_cost_allocation_tag_update",
    {
      mutates: "aws.cost.allocation_tag.update",
      // Each key can be set back to its other status; the change reaches Cost Explorer's grouping
      // only from the next refresh, up to 24 hours later.
      recoverable: true,
      scopeTargetOf: (p) => ({
        kind: "cost-allocation-tag",
        value: p.tags.map((t) => t.key).join(","),
      }),
      scopeTargetsOf: (p) => p.tags.map((t) => ({ kind: "cost-allocation-tag", value: t.key })),
    },
    "Activate or deactivate up to 20 cost-allocation tag keys ({key, status: Active | Inactive}), the keys Cost Explorer and budgets can group and filter by. A change shows in cost data only from AWS's next refresh, up to 24 hours later, and never for past costs. Returns {ok, errors}: the keys AWS could not change, with its code and message.",
    z.object({ tags: tagStatuses }),
    async (p) => {
      const reply = await withScratchJson(
        { statuses: p.tags.map((t) => ({ TagKey: t.key, Status: t.status })) },
        (urls) =>
          deps.run([
            "ce",
            "update-cost-allocation-tags-status",
            ...COST_REGION,
            "--cost-allocation-tags-status",
            urls.statuses,
          ]),
      );
      const raw = isRecord(reply) && Array.isArray(reply["Errors"]) ? reply["Errors"] : [];
      const errors = raw.filter(isRecord).map((e) => ({
        key: typeof e["TagKey"] === "string" ? e["TagKey"] : null,
        code: typeof e["Code"] === "string" ? e["Code"] : null,
        message: typeof e["Message"] === "string" ? e["Message"] : null,
      }));
      return jsonResult({ ok: true, errors });
    },
  );
}
