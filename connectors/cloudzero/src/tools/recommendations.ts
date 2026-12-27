/** The CloudZero Optimize recommendation tools: the two reads and the status write. */

import { z } from "zod";
import { hasControlChar } from "../../../../shared/control-chars.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../../shared/search-filter.ts";
import {
  type CloudzeroClient,
  checkedNextCursor,
  cursorArg,
  DEFAULT_LIMIT,
  idArg,
  orNotFound,
  required,
  requiredList,
  testMode,
  withQuery,
} from "../client.ts";
import { cloudzeroRecommendation, RECOMMENDATION_STATUSES } from "../recommendation.ts";
import { mapList } from "./pages.ts";
import type { ReadRegistrar, WriteRegistrar } from "./registrars.ts";
import { idempotency, unconfirmed } from "./writes.ts";

const RECOMMENDATION_SHAPE =
  "the shared recommendation `{ id, provider, accountId, service, resource, description, type, category, saving, resourcesAffected, createdAt, documentationUrl, status }` plus CloudZero's `effort`, `workItem`, `costImpactLast30Days` and `realizedSavingsLast30Days`. `saving` is the last 30 days' cost impact as a monthly figure; `description` is the title; `type` is the recommendation type id (e.g. CIR-AWS-00216); `status` is one of not_started, in_progress, addressed, ignored. CloudZero's own metadata, suggested actions and change reasons are left out";

export const RECOMMENDATION_TEST_MODE_REFUSAL =
  "CloudZero documents no test mode for recommendations; unset CLOUDZERO_TEST_KEY to change a live recommendation";

/** Refuses a recommendation change while CLOUDZERO_TEST_KEY is set: it would reach live data. */
function recommendationRefusal(): string | undefined {
  return testMode() ? RECOMMENDATION_TEST_MODE_REFUSAL : undefined;
}

const reasonArg = z
  .string()
  .max(256)
  .refine((s) => !hasControlChar(s), "a reason with no control characters");

/**
 * The raw recommendation with `id`, or "no CloudZero recommendation <id>". Optimize documents
 * only 200 and 422, no 404: either refusal reads as "no such recommendation" (UNVERIFIED against a
 * live account).
 */
async function readRawRecommendation(plain: CloudzeroClient, id: string): Promise<unknown> {
  const root = await orNotFound(
    () => plain.get(`/v2/optimize/recommendations/${encodeURIComponent(id)}`),
    `no CloudZero recommendation ${id}`,
    [404, 422],
  );
  return required(root, "recommendation", "/v2/optimize/recommendations/{recommendationId}");
}

export function registerRecommendationReads(reg: ReadRegistrar, plain: CloudzeroClient): void {
  reg(
    "cloudzero_recommendation_list",
    `List CloudZero Optimize recommendations (\`GET /v2/optimize/recommendations\`), largest cost impact first. Each item is ${RECOMMENDATION_SHAPE}. CloudZero leaves out recommendations worth under $1 over 30 days. \`status\` keeps only the given statuses. \`limit\` is the page size (1 to 1000, default 100); \`nextCursor\` goes back as \`cursor\` (CloudZero then ignores the other filters and keeps the first page's). Needs the key scope \`optimize:list_recommendations\`. CloudZero documents no test mode here: this reads live recommendations even while CLOUDZERO_TEST_KEY is set. Returns \`{ items, nextCursor, skipped }\`; \`skipped\` counts entries with no recommendation id (e.g. group rows).`,
    z.object({
      status: z.array(z.enum(RECOMMENDATION_STATUSES)).max(4).optional(),
      limit: z.number().int().min(1).max(1000).optional(),
      cursor: cursorArg.optional(),
    }),
    async (p) => {
      const params = new URLSearchParams({ limit: String(p.limit ?? DEFAULT_LIMIT) });
      for (const status of p.status ?? []) params.append("status", status);
      if (p.cursor !== undefined) params.set("cursor", p.cursor);
      const endpoint = "/v2/optimize/recommendations";
      const root = await plain.get(withQuery(endpoint, params));
      const page = mapList(
        requiredList(root, "recommendations", endpoint),
        cloudzeroRecommendation,
      );
      return jsonResult({ ...page, nextCursor: checkedNextCursor(root) });
    },
  );

  reg(
    "cloudzero_recommendation_get",
    `Get one CloudZero Optimize recommendation by its \`recommendationId\` (\`GET /v2/optimize/recommendations/{recommendationId}\`): ${RECOMMENDATION_SHAPE}. Needs the key scope \`optimize:get_recommendation\`. Reads the live recommendation even while CLOUDZERO_TEST_KEY is set.`,
    z.object({ recommendationId: idArg }),
    async (p) => {
      const recommendation = cloudzeroRecommendation(
        await readRawRecommendation(plain, p.recommendationId),
      );
      if (recommendation === null) {
        throw new Error(`CloudZero's recommendation ${p.recommendationId} has no id`);
      }
      return jsonResult(recommendation);
    },
  );
}

export function registerRecommendationWrites({
  registerWriteTool,
  plain,
}: {
  registerWriteTool: WriteRegistrar;
  plain: CloudzeroClient;
}): void {
  registerWriteTool(
    "cloudzero_recommendation_update",
    {
      mutates: "cloudzero.recommendation.update",
      // The recommendation is recorded before the write; its earlier status can be set again.
      recoverable: false,
      capturePreState: async (p) => ({
        ...cloudzeroRecommendation(await readRawRecommendation(plain, p.recommendationId)),
      }),
      scopeTargetOf: (p) => ({ kind: "recommendation", value: p.recommendationId }),
      refuseBefore: recommendationRefusal,
    },
    "Set the status of one CloudZero Optimize recommendation by its `recommendationId`: not_started, in_progress, addressed or ignored, with an optional `reason` (up to 256 characters) that CloudZero records in its activity log. Sent as CloudZero's bulk update (`PATCH /v2/optimize/recommendations`) naming this one recommendation. The status is the organization's, seen by everyone in CloudZero. The recommendation is read first, so an unknown id is refused. CloudZero documents no test mode for recommendations, so this is refused while CLOUDZERO_TEST_KEY is set. Needs the key scopes `optimize:get_recommendation` and `optimize:update_recommendations`. Returns `{ ok, recommendationId, status }`.",
    z.object({
      recommendationId: idArg,
      status: z.enum(RECOMMENDATION_STATUSES),
      reason: reasonArg.optional(),
    }),
    async (p) => {
      const refusal = recommendationRefusal();
      if (refusal !== undefined) throw new Error(refusal);
      await readRawRecommendation(plain, p.recommendationId);
      const root = await plain.send(
        "PATCH",
        "/v2/optimize/recommendations",
        {
          recommendation_ids: [p.recommendationId],
          updates: { status: p.status },
          ...(p.reason === undefined ? {} : { reason: p.reason }),
        },
        idempotency(),
      );
      const ids = asRecord(root)?.["recommendation_ids"];
      if (!Array.isArray(ids) || ids.length !== 1 || ids[0] !== p.recommendationId) {
        throw unconfirmed(`recommendation ${p.recommendationId}`);
      }
      return jsonResult({ ok: true, recommendationId: p.recommendationId, status: p.status });
    },
  );
}
