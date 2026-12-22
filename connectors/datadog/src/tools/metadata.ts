import { z } from "zod";
import { hasControlChar } from "../../../../shared/control-chars.ts";
import { currencyOrNull, textOrNull } from "../../../../shared/cost-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  at,
  type DatadogClient,
  mapList,
  metricArg,
  requiredList,
  strings,
  withQuery,
} from "../client.ts";
import type { ReadRegistrar } from "./registrars.ts";

const monthArg = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "a month as YYYY-MM");

/** A provider as Datadog names it: `aws`, `gcp`, `Oracle`, `Snowflake`, ... */
export const providerArg = z
  .string()
  .min(1)
  .max(100)
  .refine((s) => !hasControlChar(s), "a provider with no control characters");

/** What the cost data holds: its metrics, its currency and the tags it can be grouped by. */
export function registerMetadataTools(
  reg: ReadRegistrar,
  client: DatadogClient,
  now: () => number,
): void {
  reg(
    "datadog_cost_metric_list",
    "List the Datadog Cloud Cost metrics that have data in a month (`GET /api/v2/cost/tag_metadata/metrics`), e.g. `aws.cost.amortized`: the names `datadog_cost_list` and `datadog_budget_create` take as `metric`. Metrics are often different views of the same spend (amortized, net, on-demand), so do not add them together. `month` is `YYYY-MM` (default: this UTC month). `provider` keeps one provider, case-sensitive as Datadog names it (`aws`, `azure`, `gcp`, `Oracle`, `Snowflake`, ...). `dominantCurrency` is the main billing currency Datadog saw that month, or null; an organization can have costs in others too. A Datadog preview API. Needs the permission `cloud_cost_management_read`. Returns `{ month, items: [{ metric }], dominantCurrency }`.",
    z.object({ month: monthArg.optional(), provider: providerArg.optional() }),
    async (p) => {
      const month = p.month ?? new Date(now()).toISOString().slice(0, 7);
      const params = new URLSearchParams({ "filter[month]": month });
      if (p.provider !== undefined) params.set("filter[provider]", p.provider);
      const metricsPath = "/api/v2/cost/tag_metadata/metrics";
      const currencyPath = "/api/v2/cost/tag_metadata/currency";
      const [metrics, currency] = await Promise.all([
        client.get(withQuery(metricsPath, params)),
        client.get(withQuery(currencyPath, params)),
      ]);
      const { items } = mapList(requiredList(metrics, ["data"], metricsPath), (raw) => {
        const metric = textOrNull(at(raw, ["id"]));
        return metric === null ? null : { metric };
      });
      const [first] = requiredList(currency, ["data"], currencyPath);
      return jsonResult({ month, items, dominantCurrency: currencyOrNull(at(first, ["id"])) });
    },
  );

  reg(
    "datadog_cost_tag_key_list",
    "List the tag keys Datadog Cloud Cost data can be grouped and filtered by (`GET /api/v2/cost/tag_keys`), e.g. `service`, `team` or `aws_product`: what `datadog_cost_list` takes in `groupBy` and `filters`. `metric` keeps the keys found on one cost metric. Each item is `{ key, sources, description, exampleValues }`; Datadog may give no description or examples. Needs the permission `cloud_cost_management_read`. Returns `{ items }`.",
    z.object({ metric: metricArg.optional() }),
    async (p) => {
      const params = new URLSearchParams();
      if (p.metric !== undefined) params.set("filter[metric]", p.metric);
      const path = "/api/v2/cost/tag_keys";
      const root = await client.get(withQuery(path, params));
      const { items } = mapList(requiredList(root, ["data"], path), (raw) => {
        const key = textOrNull(at(raw, ["attributes", "value"])) ?? textOrNull(at(raw, ["id"]));
        if (key === null) return null;
        return {
          key,
          sources: strings(at(raw, ["attributes", "sources"])),
          description: textOrNull(at(raw, ["attributes", "details", "description"])),
          exampleValues: strings(at(raw, ["attributes", "details", "tag_values"])),
        };
      });
      return jsonResult({ items });
    },
  );
}
