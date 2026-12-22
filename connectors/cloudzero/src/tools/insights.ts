/** The CloudZero Insight tools: the two reads and the status write. */

import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../../shared/search-filter.ts";
import {
  type CloudzeroClient,
  checkedNextCursor,
  cursorArg,
  DEFAULT_LIMIT,
  idArg,
  limitArg,
  orNotFound,
  required,
  requiredList,
  withQuery,
  withTestMode,
} from "../client.ts";
import { cloudzeroInsight, EFFORTS, INSIGHT_STATUSES } from "../insight.ts";
import { mapList } from "./pages.ts";
import type { ReadRegistrar, WriteRegistrar } from "./registrars.ts";
import { TEST_MODE_NOTE } from "./test-mode.ts";
import { idempotency } from "./writes.ts";

const INSIGHT_SHAPE =
  "`{ id, title, status, effort, category, costImpact, description, link, created, lastUpdated }`: `status` is one of new, in_progress, on_hold, addressed, ignored; `description` is cut at 2000 characters; `link` is kept only when it is an http(s) URL";

/** The raw insight with `id`, or "no CloudZero insight <id>". */
async function readRawInsight(testable: CloudzeroClient, id: string): Promise<unknown> {
  const root = await orNotFound(
    () => testable.get(`/v2/insights/${encodeURIComponent(id)}`),
    `no CloudZero insight ${id}`,
  );
  return required(root, "insight", "/v2/insights/{insightId}");
}

export function registerInsightReads(reg: ReadRegistrar, testable: CloudzeroClient): void {
  reg(
    "cloudzero_insight_list",
    `List CloudZero Insights (\`GET /v2/insights\`): cost anomalies CloudZero found and issues people filed. Each item is ${INSIGHT_SHAPE}. \`status\` and \`effort\` keep only the insights with one of the given values. From 2027-01-01 CloudZero reports anomalies as incidents, not insights, so new anomalies stop appearing here. \`limit\` is the page size (1 to 500, default 100); \`nextCursor\` goes back as \`cursor\`. Needs the key scope \`insights:read_insights\`. Returns \`{ items, nextCursor, skipped }\`.${TEST_MODE_NOTE}`,
    z.object({
      status: z.array(z.enum(INSIGHT_STATUSES)).max(5).optional(),
      effort: z.array(z.enum(EFFORTS)).max(4).optional(),
      limit: limitArg,
      cursor: cursorArg.optional(),
    }),
    async (p) => {
      const params = new URLSearchParams({ limit: String(p.limit ?? DEFAULT_LIMIT) });
      for (const status of p.status ?? []) params.append("status", status);
      for (const effort of p.effort ?? []) params.append("effort", effort);
      if (p.cursor !== undefined) params.set("cursor", p.cursor);
      const endpoint = "/v2/insights";
      const root = await testable.get(withQuery(endpoint, params));
      const page = mapList(requiredList(root, "insights", endpoint), cloudzeroInsight);
      return jsonResult(withTestMode({ ...page, nextCursor: checkedNextCursor(root) }));
    },
  );

  reg(
    "cloudzero_insight_get",
    `Get one CloudZero Insight by its \`insightId\` (\`GET /v2/insights/{insightId}\`): ${INSIGHT_SHAPE}. Needs the key scope \`insights:read_insight\`.${TEST_MODE_NOTE}`,
    z.object({ insightId: idArg }),
    async (p) => {
      const insight = cloudzeroInsight(await readRawInsight(testable, p.insightId));
      if (insight === null) throw new Error(`CloudZero's insight ${p.insightId} has no id`);
      return jsonResult(withTestMode(insight));
    },
  );
}

export function registerInsightWrites({
  registerWriteTool,
  testable,
}: {
  registerWriteTool: WriteRegistrar;
  testable: CloudzeroClient;
}): void {
  registerWriteTool(
    "cloudzero_insight_update",
    {
      mutates: "cloudzero.insight.update",
      // The insight is recorded before the write; its earlier status can be set again.
      recoverable: false,
      capturePreState: async (p) => ({
        ...cloudzeroInsight(await readRawInsight(testable, p.insightId)),
      }),
      scopeTargetOf: (p) => ({ kind: "insight", value: p.insightId }),
    },
    `Set the status of a CloudZero Insight by its \`insightId\` (\`PATCH /v2/insights/{insightId}\`, sending the status alone): new, in_progress, on_hold, addressed or ignored. The status is the organization's, seen by everyone in CloudZero. The insight is read first, so an unknown id is refused. From 2027-01-01 CloudZero reports anomalies as incidents rather than insights. Needs the key scopes \`insights:read_insight\` and \`insights:update_insight\`. Returns \`{ ok, insight }\`, the insight after the change (null if CloudZero's reply could not be read; the change was still made).${TEST_MODE_NOTE}`,
    z.object({ insightId: idArg, status: z.enum(INSIGHT_STATUSES) }),
    async (p) => {
      await readRawInsight(testable, p.insightId);
      const root = await testable.send(
        "PATCH",
        `/v2/insights/${encodeURIComponent(p.insightId)}`,
        { status: p.status },
        idempotency(),
      );
      return jsonResult(
        withTestMode({ ok: true, insight: cloudzeroInsight(asRecord(root)?.["insight"]) }),
      );
    },
  );
}
