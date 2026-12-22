import { z } from "zod";
import type { ConsentServer } from "../../../shared/consent-kit.ts";
import {
  type CostListPage,
  type CostRow,
  costWindow,
  MAX_EPOCH_MS,
} from "../../../shared/cost-kit.ts";
import type { JsonFetch } from "../../../shared/env-json-api.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult as jsonResult,
} from "../../../shared/mcp-tool-kit.ts";
import {
  checkedNextCursor,
  cloudzeroClients,
  cursorArg,
  DEFAULT_LIMIT,
  filtersArg,
  groupDimensionArg,
  idArg,
  limitArg,
  orNotFound,
  required,
  requiredList,
  withQuery,
  withTestMode,
} from "./client.ts";
import { cloudzeroCostRow } from "./cost-row.ts";
import { type CloudzeroView, cloudzeroView } from "./view.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const CLOUDZERO_TOOL_NAMES = [
  "cloudzero_cost_list",
  "cloudzero_dimension_list",
  "cloudzero_view_list",
  "cloudzero_view_get",
] as const;

/** The server the tools register on: the consent kit's shape plus the read registrar's. */
export type CloudzeroServer = ConsentServer & { tool: (...args: never) => unknown };

export interface CloudzeroDeps {
  readonly fetch?: JsonFetch;
  /** The clock, for the cost window. */
  readonly now?: () => number;
}

const DAY_MS = 86_400_000;

/** The UTC midnight after `ms`: a default end that stays the same for the rest of the day. */
function nextUtcMidnight(ms: number): number {
  return (Math.floor(ms / DAY_MS) + 1) * DAY_MS;
}

const COST_TYPES = [
  "real_cost",
  "billed_cost",
  "discounted_cost",
  "amortized_cost",
  "discounted_amortized_cost",
  "on_demand_cost",
  "invoiced_amortized_cost",
  "usage_amount",
] as const;

const epochMsArg = z.number().int().min(0).max(MAX_EPOCH_MS);

const TEST_MODE_NOTE =
  " While CLOUDZERO_TEST_KEY is set the request runs in CloudZero's test mode, which shows only what writes with the same test key made, and the answer carries `testMode: true`.";

export function registerCloudzeroTools(server: CloudzeroServer): void {
  registerCloudzeroToolsWith(server, {});
}

/** {@link registerCloudzeroTools} with the fetch seam injected, for tests. */
export function registerCloudzeroToolsWith(server: CloudzeroServer, deps: CloudzeroDeps): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
  const { testable, plain } = cloudzeroClients(deps.fetch);
  const now = deps.now ?? Date.now;

  reg(
    "cloudzero_cost_list",
    "List CloudZero cost by UTC day (`GET /v2/billing/costs`, `granularity=daily`), as the shared cost row `{ date, amount, currency, groups }`. **CloudZero allows 60 calls a day** to this endpoint, shared with its AI-signals costs; a page fetched with `cursor` does not count. This tool asks for exactly one page per call and never pages on its own: `nextCursor` (null on the last page; a page holds up to 10,000 rows) goes back as `cursor`, with the same other arguments, within 24 hours (after that CloudZero answers 410 and the query must be run again). `sinceMs` and `untilMs` are epoch milliseconds; the start is moved back to UTC midnight, the end defaults to the next UTC midnight and the start to 7 days before the end, and a window may not exceed 366 days. `groupBy` takes up to 4 dimension ids from `cloudzero_dimension_list` (each row's `groups` follows that order; a `Tag:<key>` dimension is named `tag:<key>`, and a dimension a row lacks has value null). `filters` maps dimension ids to the values to keep, or, with a leading `!` on the id, to leave out. `costType` defaults to `real_cost`. `amount` is in the organization's billing currency, which CloudZero does not report, so `currency` is null. `skipped` counts rows whose day or amount could not be read. Needs the key scope `billing:read_costs`. Returns `{ items, nextCursor, skipped }`.",
    z.object({
      sinceMs: epochMsArg.optional(),
      untilMs: epochMsArg.optional(),
      groupBy: z.array(groupDimensionArg).max(4).optional(),
      filters: filtersArg.optional(),
      costType: z.enum(COST_TYPES).optional(),
      cursor: cursorArg.optional(),
    }),
    async (p) => {
      const nowMs = now();
      const window = costWindow(p.sinceMs, p.untilMs ?? nextUtcMidnight(nowMs), nowMs, {
        defaultDays: 7,
        maxDays: 366,
      });
      const groupBy = p.groupBy ?? [];
      const params = new URLSearchParams();
      params.set("start_date", new Date(window.startMs ?? window.endMs).toISOString());
      params.set("end_date", new Date(window.endMs).toISOString());
      params.set("granularity", "daily");
      params.set("cost_type", p.costType ?? "real_cost");
      for (const dimension of groupBy) params.append("group_by", dimension);
      if (p.filters !== undefined && Object.keys(p.filters).length > 0) {
        params.set("filters", JSON.stringify(p.filters));
      }
      if (p.cursor !== undefined) params.set("cursor", p.cursor);
      const endpoint = "/v2/billing/costs";
      const root = await plain.get(withQuery(endpoint, params));
      const items: CostRow[] = [];
      let skipped = 0;
      for (const raw of requiredList(root, "costs", endpoint)) {
        const row = cloudzeroCostRow(raw, groupBy);
        if (row === null) skipped++;
        else items.push(row);
      }
      const page: CostListPage<CostRow> = { items, nextCursor: checkedNextCursor(root), skipped };
      return jsonResult(page);
    },
  );

  reg(
    "cloudzero_dimension_list",
    "List the dimensions CloudZero cost can be grouped and filtered by (`GET /v2/billing/dimensions`): each `{ id, name }`, where `id` is what `cloudzero_cost_list` takes in `groupBy` and `filters` (e.g. `Service`, `Account`, `Tag:Name`, `CZ:Defined:ServiceDetail`). `includeHidden` adds the dimensions hidden in CostFormation. Needs the key scope `billing:read_dimensions`. Returns `{ items }`.",
    z.object({ includeHidden: z.boolean().optional() }),
    async (p) => {
      const params = new URLSearchParams();
      if (p.includeHidden === true) params.set("include_hidden", "true");
      const endpoint = "/v2/billing/dimensions";
      const root = await plain.get(withQuery(endpoint, params));
      return jsonResult({ items: requiredList(root, "dimensions", endpoint) });
    },
  );

  reg(
    "cloudzero_view_list",
    `List CloudZero Views (\`GET /v2/views\`): the saved cost views budgets are built on. Each item is \`{ id, name, principalDimension, filter, visibility, lastUpdated, notifications, alertRecipients }\`. A view's alert recipients are counted in \`alertRecipients\` (\`emailCount\`, \`slackChannelCount\`, \`includeAllOrganizers\`), never listed, and the users who made and own it are left out. \`filter\` is the view's dimension filter as CloudZero holds it (tag values included). \`limit\` is the page size (1 to 500, default 100); \`nextCursor\` goes back as \`cursor\` for the next page (null on the last). Needs the key scope \`views:read_views\`. Returns \`{ items, nextCursor, skipped }\`; \`skipped\` counts views with no id or name.${TEST_MODE_NOTE}`,
    z.object({ limit: limitArg, cursor: cursorArg.optional() }),
    async (p) => {
      const params = new URLSearchParams({ limit: String(p.limit ?? DEFAULT_LIMIT) });
      if (p.cursor !== undefined) params.set("cursor", p.cursor);
      const endpoint = "/v2/views";
      const root = await testable.get(withQuery(endpoint, params));
      const items: CloudzeroView[] = [];
      let skipped = 0;
      for (const raw of requiredList(root, "views", endpoint)) {
        const view = cloudzeroView(raw);
        if (view === null) skipped++;
        else items.push(view);
      }
      return jsonResult(withTestMode({ items, nextCursor: checkedNextCursor(root), skipped }));
    },
  );

  reg(
    "cloudzero_view_get",
    `Get one CloudZero View by its \`viewId\` (\`GET /v2/views/{viewId}\`), shaped as an item of \`cloudzero_view_list\`: its alert recipients are counted, never listed. Needs the key scope \`views:read_view\`.${TEST_MODE_NOTE}`,
    z.object({ viewId: idArg }),
    async (p) => {
      const endpoint = `/v2/views/${encodeURIComponent(p.viewId)}`;
      const root = await orNotFound(() => testable.get(endpoint), `no CloudZero view ${p.viewId}`);
      const view = cloudzeroView(required(root, "view", "/v2/views/{viewId}"));
      if (view === null) throw new Error(`CloudZero's view ${p.viewId} has no id or name`);
      return jsonResult(withTestMode(view));
    },
  );
}
