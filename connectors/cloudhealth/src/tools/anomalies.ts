import { z } from "zod";
import { mapList } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { ANOMALY, ANOMALY_FIELDS, anomalyIdArg, cloudhealthAnomaly } from "../anomaly.ts";
import type { CloudhealthClient } from "../client.ts";
import { gqlEnum, gqlLiteral } from "../graphql.ts";
import { nodesOf, readNode } from "../node.ts";
import type { ReadRegistrar } from "./registrars.ts";

const DEFAULT_LIMIT = 50;

const rule = (field: string, filterType: string, value: string) => ({
  field,
  filterType: gqlEnum(filterType),
  filterValues: [value],
});

export function registerAnomalyTools(reg: ReadRegistrar, client: CloudhealthClient): void {
  reg(
    "cloudhealth_cost_anomaly_list",
    "List the cost anomalies CloudHealth detected in the last 90 days, newest first (GraphQL `costAnomalies`): `{ items: [{ id, accountId, accountName, cloud, startDate, endDate, status, cost, costImpact, costImpactPercentage, durationDays, dimensions, feedback }], skipped, mayHaveMore }`. `cost` is what was spent and `costImpact` the part due to the anomaly; no currency is given. `durationDays` is null while an anomaly is active. `feedback` is what users answered, without who. Optional `cloud` (`aws`, `azure`, `gcp`) and `status` (`active`, `inactive`). `limit` is 1 to 200, default 50; CloudHealth documents no next page, so `mayHaveMore` is true when the limit was reached: narrow the filters or raise it.",
    z.object({
      cloud: z.enum(["aws", "azure", "gcp"]).optional(),
      status: z.enum(["active", "inactive"]).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    async (p) => {
      const limit = p.limit ?? DEFAULT_LIMIT;
      const filters = gqlLiteral([
        rule("timePeriod", "GT", "LAST_90"),
        ...(p.cloud === undefined ? [] : [rule("cloud", "EQ", p.cloud)]),
        ...(p.status === undefined ? [] : [rule("status", "EQ", p.status)]),
      ]);
      const sort = gqlLiteral([{ field: "startDate", direction: gqlEnum("DESC") }]);
      const data = await client.query(
        `query { costAnomalies(first: ${String(limit)}, filterRules: ${filters}, sortRules: ${sort}) { edges { node { id ${ANOMALY_FIELDS} } } } }`,
      );
      const nodes = nodesOf(data, "costAnomalies");
      return jsonResult({
        ...mapList(nodes, cloudhealthAnomaly),
        mayHaveMore: nodes.length >= limit,
      });
    },
  );

  reg(
    "cloudhealth_cost_anomaly_get",
    "Get one CloudHealth cost anomaly by its `anomalyId`, the CRN from `cloudhealth_cost_anomaly_list` (GraphQL `node`), in the same shape.",
    z.object({ anomalyId: anomalyIdArg }),
    async (p) => jsonResult(cloudhealthAnomaly(await readNode(client, ANOMALY, p.anomalyId))),
  );
}
