/**
 * The aws connector's cost tools: Cost Explorer, Budgets, cost anomalies, cost-allocation tags and
 * Cost Optimization Hub, in the cost kit's shapes. Registered by `registerAwsTools` with its own two
 * registrars, so every write here goes through the same consent gate as the connector's other
 * writes. Design: docs/superpowers/specs/2026-12-20-cost-connectors-design.md (step 1).
 *
 * Every JSON structure reaches the CLI as `file://<path>` in a scratch directory that is removed
 * however the call ends; a caller value never becomes a JSON argument.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { awsCliArg } from "../../../shared/cli-json-kit.ts";
import type { WriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { cliDay, cliEndDay, costWindow, MAX_EPOCH_MS } from "../../../shared/cost-kit.ts";
import type { createZodToolRegistrar } from "../../../shared/mcp-tool-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import { CE_METRICS, ceCostRows } from "./cost-explorer.ts";

/** Cost Explorer and Cost Optimization Hub have one endpoint, in us-east-1 (commercial partition). */
export const COST_REGION = ["--region", "us-east-1"] as const;

const CE_CHARGE =
  "One Cost Explorer request (AWS charges USD 0.01 per request); never pages on its own — pass nextCursor back for the next page.";

export interface AwsCostToolDeps {
  /** The read registrar `registerAwsTools` builds. */
  readonly reg: ReturnType<typeof createZodToolRegistrar>;
  readonly registerWriteTool: WriteToolRegistrar;
  /** `aws <args> --output json`, parsed; throws on a non-zero exit. */
  readonly run: (args: readonly string[]) => Promise<unknown>;
  /** `aws <args>`, for a command that prints nothing; throws on a non-zero exit. */
  readonly runOk: (args: readonly string[]) => Promise<void>;
  readonly now: () => number;
}

/**
 * Write each document to its own file in a fresh scratch directory (owner-only, never over an
 * existing file), hand `fn` the `file://` URL of each, and remove the directory however `fn` ends.
 */
export async function withScratchJson<K extends string, T>(
  files: Readonly<Record<K, unknown>>,
  fn: (urls: Readonly<Record<K, string>>) => Promise<T>,
): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "nimbus-aws-cost-"));
  try {
    const urls = {} as Record<K, string>;
    for (const key of Object.keys(files) as K[]) {
      const path = join(dir, `${key}.json`);
      writeFileSync(path, JSON.stringify(files[key]), {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
      urls[key] = `file://${path}`;
    }
    return await fn(urls);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const epochMs = z.number().int().nonnegative().max(MAX_EPOCH_MS);

const groupBySchema = z.object({
  type: z.enum(["DIMENSION", "TAG", "COST_CATEGORY"]),
  key: awsCliArg.max(1024),
});

export function registerAwsCostTools(deps: AwsCostToolDeps): void {
  const { reg } = deps;

  reg(
    "aws_cost_list",
    `AWS spend from Cost Explorer (get-cost-and-usage) as cost rows: {items: [{date, amount, currency, groups: [{name, value}], attributes: {end, estimated, unit?}}], nextCursor, skipped}. ${CE_CHARGE} Window: sinceMs/untilMs (default the last 30 days, at most 400; AWS keeps the current month plus 13). groupBy: up to 2 of {type: DIMENSION|TAG|COST_CATEGORY, key}; a group is named by the dimension key, 'tag:<key>' or 'cost_category:<key>', and an untagged value is null. services narrows to those Cost Explorer service names. A usage metric has no currency; its unit is attributes.unit. A row whose amount is not a number is skipped and counted.`,
    z.object({
      sinceMs: epochMs.optional(),
      untilMs: epochMs.optional(),
      granularity: z.enum(["DAILY", "MONTHLY"]).default("DAILY"),
      metric: z.enum(CE_METRICS).default("UnblendedCost"),
      groupBy: z.array(groupBySchema).max(2).optional(),
      services: z.array(awsCliArg.max(1024)).min(1).max(10).optional(),
      cursor: awsCliArg.max(8192).optional(),
    }),
    async (p) => {
      const window = costWindow(p.sinceMs, p.untilMs, deps.now(), {
        defaultDays: 30,
        maxDays: 400,
      });
      const groupBy = p.groupBy ?? [];
      const files: Record<string, unknown> = {};
      if (groupBy.length > 0) files["groupBy"] = groupBy.map((g) => ({ Type: g.type, Key: g.key }));
      if (p.services !== undefined) {
        files["filter"] = {
          Dimensions: { Key: "SERVICE", Values: p.services, MatchOptions: ["EQUALS"] },
        };
      }
      const reply = await withScratchJson(files, (urls) =>
        deps.run([
          "ce",
          "get-cost-and-usage",
          ...COST_REGION,
          "--time-period",
          `Start=${cliDay(window.startMs ?? 0)},End=${cliEndDay(window.endMs)}`,
          "--granularity",
          p.granularity,
          "--metrics",
          p.metric,
          ...(urls["groupBy"] === undefined ? [] : ["--group-by", urls["groupBy"]]),
          ...(urls["filter"] === undefined ? [] : ["--filter", urls["filter"]]),
          ...(p.cursor === undefined ? [] : ["--next-page-token", p.cursor]),
        ]),
      );
      return jsonResult(ceCostRows(reply, p.metric, groupBy));
    },
  );
}
