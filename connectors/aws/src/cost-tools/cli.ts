/**
 * What every aws cost tool group shares about calling the CLI: the dependencies they are handed, the
 * one region the cost services answer in, JSON arguments passed as scratch files, and one-page
 * pagination.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { awsCliArg } from "../../../../shared/cli-json-kit.ts";
import type { WriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import { MAX_EPOCH_MS } from "../../../../shared/cost-kit.ts";
import type { createZodToolRegistrar } from "../../../../shared/mcp-tool-kit.ts";

/** Cost Explorer and Cost Optimization Hub have one endpoint, in us-east-1 (commercial partition). */
export const COST_REGION = ["--region", "us-east-1"] as const;

export const CE_CHARGE =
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

export const epochMs = z.number().int().nonnegative().max(MAX_EPOCH_MS);

/** How many records one list call returns at most (the service's MaxResults). */
export const limit = z.number().int().min(1).max(100).default(50);

/** The CLI's own pagination for an auto-paginated list: one page of `max`, from `cursor`. */
/**
 * How one service family pages: the flag that takes its page token and the reply key that holds
 * the next one. These are the service's own parameters, not the CLI's --starting-token, because
 * the CLI refuses those beside --no-paginate.
 */
export interface Paging {
  readonly tokenFlag: string;
  readonly tokenKey: string;
}
/** The Cost Explorer anomaly commands (GetAnomalies, GetAnomalyMonitors, GetAnomalySubscriptions). */
export const CE_ANOMALY_PAGING: Paging = {
  tokenFlag: "--next-page-token",
  tokenKey: "NextPageToken",
};
/** ListCostAllocationTags and Budgets' DescribeBudgets. */
export const NEXT_TOKEN_PAGING: Paging = { tokenFlag: "--next-token", tokenKey: "NextToken" };
/** Cost Optimization Hub, which spells its token in camelCase. */
export const COH_PAGING: Paging = { tokenFlag: "--next-token", tokenKey: "nextToken" };

/**
 * One service page of at most `max` records: exactly one request. Without --no-paginate the CLI
 * follows page tokens itself, and a service may return a short page with a token, so even equal
 * --page-size and --max-items can mean several requests (each billed, for Cost Explorer).
 */
export function pageArgs(max: number, cursor: string | undefined, paging: Paging): string[] {
  return [
    "--no-paginate",
    "--max-results",
    String(max),
    ...(cursor === undefined ? [] : [paging.tokenFlag, cursor]),
  ];
}

/** A 12-digit AWS account id. */
export const accountIdArg = awsCliArg.regex(/^\d{12}$/, "not a 12-digit AWS account id");

/** An email address as a subscriber takes it (the documented 6 to 302 characters). */
export const email = awsCliArg.min(6).max(302).check(z.email("not an email address"));
