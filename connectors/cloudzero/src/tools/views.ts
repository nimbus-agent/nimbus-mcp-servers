/** The CloudZero View reads. */

import { z } from "zod";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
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
import { type CloudzeroView, cloudzeroView } from "../view.ts";
import type { ReadRegistrar } from "./registrars.ts";
import { TEST_MODE_NOTE } from "./test-mode.ts";

export function registerViewTools(reg: ReadRegistrar, testable: CloudzeroClient): void {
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
