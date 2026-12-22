import { z } from "zod";
import { hasControlChar } from "../../../../shared/control-chars.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { at, type DatadogClient, mapList, requiredList, withQuery } from "../client.ts";
import { datadogRecommendation } from "../recommendation.ts";
import type { ReadRegistrar } from "./registrars.ts";

const PATH = "/api/v2/cost/recommendations";
const DEFAULT_LIMIT = 50;
const VIEWS = ["all", "active", "dismissed", "open", "in-progress", "completed"] as const;

/** A page token: printable ASCII with no space, 1 to 8192 characters. */
const CURSOR = /^[!-~]{1,8192}$/;

const cursorArg = z.string().regex(CURSOR, "cursor must be the nextCursor of a previous page");

/**
 * The next page's token, or null on the last page. One this connector could not take back is an
 * error: read as the last page, it would make a total built from the pages short.
 */
function nextCursor(root: unknown): string | null {
  const token = at(root, ["meta", "page", "next_page_token"]);
  if (token === undefined || token === null || token === "") return null;
  if (typeof token === "string" && CURSOR.test(token)) return token;
  throw new Error("Datadog returned a next page this connector cannot page to");
}

export function registerRecommendationTools(reg: ReadRegistrar, client: DatadogClient): void {
  reg(
    "datadog_cost_recommendation_list",
    "List Datadog's current Cloud Cost recommendations, largest saving first (`POST /api/v2/cost/recommendations`, a read), as the shared recommendation `{ id, provider, accountId, service, resource, description, type, category, saving, resourcesAffected, createdAt, documentationUrl, status }` plus Datadog's `resourceKey`, `effort`, `risk`, `dailyCost` and `generatedAt`. **`saving` and `dailyCost` are per day** (`saving.period` is `day`): multiply by 30 for a monthly figure. `description` is the recommender's id (e.g. `aws_ec2_instance_unused`), `service` the resource type and `type` what to do (e.g. terminate). Datadog makes the list again every day, so an `id` may change from one day to the next; `resourceKey` names the resource. `view` is active (default: not dismissed), all, open, in-progress, completed or dismissed. `filter` is an optional Datadog filter, e.g. `@cloud_provider:aws AND team:payments`. `limit` is the page size (1 to 500, default 50); `nextCursor` goes back as `cursor`, with the same other arguments (null on the last page). A Datadog preview API, and read only: a recommendation's status is changed in Datadog. Needs the permission `cloud_cost_management_read`. Returns `{ items, nextCursor, skipped }`; `skipped` counts entries with no id.",
    z.object({
      view: z.enum(VIEWS).optional(),
      filter: z
        .string()
        .min(1)
        .max(1024)
        .refine((s) => !hasControlChar(s), "a filter with no control characters")
        .optional(),
      limit: z.number().int().min(1).max(500).optional(),
      cursor: cursorArg.optional(),
    }),
    async (p) => {
      const params = new URLSearchParams({ "page[size]": String(p.limit ?? DEFAULT_LIMIT) });
      if (p.cursor !== undefined) params.set("page[token]", p.cursor);
      const root = await client.post(withQuery(PATH, params), {
        data: {
          type: "recommendations_filter",
          attributes: {
            view: p.view ?? "active",
            ...(p.filter === undefined ? {} : { filter: p.filter }),
            sort: [{ expression: "@potential_daily_savings", order: "DESC" }],
          },
        },
      });
      const page = mapList(requiredList(root, ["data"], PATH), datadogRecommendation);
      return jsonResult({
        items: page.items,
        nextCursor: nextCursor(root),
        skipped: page.skipped,
      });
    },
  );
}
