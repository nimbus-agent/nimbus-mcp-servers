import { z } from "zod";
import type { ConsentServer } from "../../../shared/consent-kit.ts";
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
  idArg,
  limitArg,
  orNotFound,
  required,
  requiredList,
  withQuery,
  withTestMode,
} from "./client.ts";
import { type CloudzeroView, cloudzeroView } from "./view.ts";

/** Tool names exposed by this connector — for contract/introspection tests. */
export const CLOUDZERO_TOOL_NAMES = [
  "cloudzero_dimension_list",
  "cloudzero_view_list",
  "cloudzero_view_get",
] as const;

/** The server the tools register on: the consent kit's shape plus the read registrar's. */
export type CloudzeroServer = ConsentServer & { tool: (...args: never) => unknown };

export interface CloudzeroDeps {
  readonly fetch?: JsonFetch;
}

const TEST_MODE_NOTE =
  " While CLOUDZERO_TEST_KEY is set the request runs in CloudZero's test mode, which shows only what writes with the same test key made, and the answer carries `testMode: true`.";

export function registerCloudzeroTools(server: CloudzeroServer): void {
  registerCloudzeroToolsWith(server, {});
}

/** {@link registerCloudzeroTools} with the fetch seam injected, for tests. */
export function registerCloudzeroToolsWith(server: CloudzeroServer, deps: CloudzeroDeps): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
  const { testable, plain } = cloudzeroClients(deps.fetch);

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
