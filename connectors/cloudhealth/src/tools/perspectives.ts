import { z } from "zod";
import { textOrNull } from "../../../../shared/cost-kit.ts";
import { at, mapList } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../../shared/search-filter.ts";
import { type CloudhealthClient, orNotFound, withQuery } from "../client.ts";
import { cloudhealthPerspective } from "../perspective.ts";
import type { ReadRegistrar } from "./registrars.ts";

const PATH = "/v1/perspective_schemas";

export function registerPerspectiveTools(reg: ReadRegistrar, client: CloudhealthClient): void {
  reg(
    "cloudhealth_perspective_list",
    "List CloudHealth perspectives (`GET /v1/perspective_schemas`): the named groupings an organization reports its cloud spend by. Archived ones are left out unless `includeArchived` is true. Returns `{ items: [{ id, name, active }], skipped }`; `skipped` counts entries without a name. To read cost by a perspective, take its dimension name from `cloudhealth_cost_dimension_list`.",
    z.object({ includeArchived: z.boolean().optional() }),
    async (p) => {
      const params = new URLSearchParams({ active_only: String(p.includeArchived !== true) });
      const reply = asRecord(await client.get(withQuery(PATH, params)));
      if (reply === undefined) throw new Error("CloudHealth's perspective list is not an object");
      return jsonResult(
        mapList(Object.entries(reply), (entry) => {
          const [id, raw] = entry as [string, unknown];
          const name = textOrNull(at(raw, ["name"]));
          return name === null ? null : { id, name, active: at(raw, ["active"]) === true };
        }),
      );
    },
  );

  reg(
    "cloudhealth_perspective_get",
    "Get one CloudHealth perspective by its `perspectiveId` (`GET /v1/perspective_schemas/{id}`): `{ id, name, includeInReports, rules, merges, groups }`. `rules` and `merges` are as CloudHealth writes them and refer to `groups` (`{ id, name, type }`) by id. Read only: a perspective is changed in CloudHealth.",
    z.object({
      perspectiveId: z.string().regex(/^\d{1,32}$/, "a CloudHealth perspective id: digits only"),
    }),
    async (p) => {
      const missing = `no CloudHealth perspective ${p.perspectiveId}`;
      const reply = await orNotFound(() => client.get(`${PATH}/${p.perspectiveId}`), missing);
      const perspective = cloudhealthPerspective(p.perspectiveId, reply);
      if (perspective === null) throw new Error("CloudHealth's perspective has no schema or name");
      return jsonResult(perspective);
    },
  );
}
