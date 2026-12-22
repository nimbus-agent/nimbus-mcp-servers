import { z } from "zod";
import { finiteNumber } from "../../../../shared/cost-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { datadogAnomaly } from "../anomaly.ts";
import {
  at,
  type DatadogClient,
  idArg,
  mapList,
  orNotFound,
  requiredList,
  requiredObject,
  withQuery,
} from "../client.ts";
import { epochMsArg } from "./costs.ts";
import { providerArg } from "./metadata.ts";
import type { ReadRegistrar } from "./registrars.ts";

const PATH = "/api/v2/cost/anomalies";
const DEFAULT_LIMIT = 50;

const ANOMALY_SHAPE =
  "`{ id, provider, start, end, actualCost, anomalousCostChange, maxCost, dimensions, correlatedTags, query, dismissal }`: `anomalousCostChange` is the cost above what Datadog expected, `dimensions` what the anomaly was found on, and `dismissal` (`{ cause, message, updatedAt }`, null while unresolved) why it was resolved; who resolved it is left out. Amounts are in the organization's billing currency, which Datadog does not name here. A Datadog preview API, and read only: an anomaly is dismissed in Datadog. Needs the permission `cloud_cost_management_read`";

/** Where the next page starts, or null when this one is the last. */
function nextOffset(
  offset: number,
  count: number,
  limit: number,
  total: number | null,
): number | null {
  const next = offset + count;
  const last = total === null ? count < limit : next >= total;
  return count === 0 || last ? null : next;
}

export function registerAnomalyTools(reg: ReadRegistrar, client: DatadogClient): void {
  reg(
    "datadog_cost_anomaly_list",
    `List the cost anomalies Datadog Cloud Cost found (\`GET /api/v2/cost/anomalies\`), largest cost change first. Each item is ${ANOMALY_SHAPE}. \`sinceMs\` and \`untilMs\` are epoch milliseconds, given together or not at all; without them Datadog uses its latest stable seven days. \`state\` is unresolved (default) or resolved. \`providers\` keeps up to 10 providers (\`aws\`, \`gcp\`, \`azure\`, \`Oracle\`, \`OpenAI\`, ...). Datadog leaves out changes under 1 in the billing currency. \`limit\` is the page size (1 to 200, default 50); \`nextOffset\` goes back as \`offset\` for the next page (null on the last). Returns \`{ items, totalCount, nextOffset, skipped }\`; \`skipped\` counts anomalies with no id.`,
    z.object({
      sinceMs: epochMsArg.optional(),
      untilMs: epochMsArg.optional(),
      state: z.enum(["unresolved", "resolved"]).optional(),
      providers: z.array(providerArg).max(10).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).max(1_000_000).optional(),
    }),
    async (p) => {
      const params = new URLSearchParams();
      if (p.sinceMs !== undefined && p.untilMs !== undefined) {
        if (p.untilMs <= p.sinceMs) throw new Error("untilMs must be after sinceMs");
        params.set("start", String(p.sinceMs));
        params.set("end", String(p.untilMs));
      } else if (p.sinceMs !== p.untilMs) {
        throw new Error("give both sinceMs and untilMs, or neither");
      }
      const limit = p.limit ?? DEFAULT_LIMIT;
      const offset = p.offset ?? 0;
      params.set("dismissal_cause", p.state === "resolved" ? "all" : "none");
      for (const provider of p.providers ?? []) params.append("provider_ids", provider);
      params.set("limit", String(limit));
      params.set("offset", String(offset));
      const root = await client.get(withQuery(PATH, params));
      const raws = requiredList(root, ["data", "attributes", "anomalies"], PATH);
      const { items, skipped } = mapList(raws, datadogAnomaly);
      const totalCount = finiteNumber(at(root, ["data", "attributes", "total_count"]));
      return jsonResult({
        items,
        totalCount,
        nextOffset: nextOffset(offset, raws.length, limit, totalCount),
        skipped,
      });
    },
  );

  reg(
    "datadog_cost_anomaly_get",
    `Get one Datadog cost anomaly by its \`anomalyId\` (\`GET /api/v2/cost/anomalies/{anomalyId}\`): ${ANOMALY_SHAPE}.`,
    z.object({ anomalyId: idArg }),
    async (p) => {
      const root = await orNotFound(
        () => client.get(`${PATH}/${encodeURIComponent(p.anomalyId)}`),
        `no Datadog cost anomaly ${p.anomalyId}`,
      );
      const anomaly = datadogAnomaly(
        requiredObject(root, ["data", "attributes"], `${PATH}/{anomalyId}`),
      );
      if (anomaly === null) throw new Error(`Datadog's cost anomaly ${p.anomalyId} has no id`);
      return jsonResult(anomaly);
    },
  );
}
