import { z } from "zod";
import { arrayOf } from "../../../shared/capped-list.ts";
import { type ConsentServer, createWriteToolRegistrar } from "../../../shared/consent-kit.ts";
import { pick } from "../../../shared/json-reply.ts";
import {
  createRegisterSimpleTool,
  createZodToolRegistrar,
  mcpJsonResult as jsonResult,
} from "../../../shared/mcp-tool-kit.ts";
import { readBack } from "../../../shared/send-change.ts";
import { changeIncident, type IncidentChange, listIncidents, readIncident } from "./client.ts";
import { type ClosingPhase, hasReached, shapeIncident } from "./incident.ts";

/** Tool names exposed by this connector, for contract and introspection tests. */
export const FIREHYDRANT_TOOL_NAMES = [
  "firehydrant_incidents_list",
  "firehydrant_incident_get",
  "firehydrant_incident_resolve",
  "firehydrant_incident_close",
] as const;

const incidentArgs = z.object({
  incidentId: z
    .string()
    .regex(/^[A-Za-z0-9-]{1,64}$/, "a FireHydrant incident id: letters, digits and hyphens"),
});

type IncidentArgs = z.infer<typeof incidentArgs>;

const instant = z.iso.datetime({ offset: true });

const PHASE_OF: Readonly<Record<IncidentChange, ClosingPhase>> = {
  resolve: "post_incident",
  close: "closed",
};

/** Throws unless the incident's own lifecycle shows it has not come this far yet. */
function assertNotReached(incident: Record<string, unknown>, change: IncidentChange): void {
  const reached = hasReached(incident, PHASE_OF[change]);
  if (reached === undefined) {
    throw new Error(
      `FireHydrant: the incident's lifecycle has no phase that a ${change} would end in, so whether it was done before cannot be told; nothing was changed`,
    );
  }
  if (reached) {
    throw new Error(
      `FireHydrant: this incident is already ${change}d (milestone ${String(incident["current_milestone"])}); nothing was changed`,
    );
  }
}

async function change({ incidentId }: IncidentArgs, kind: IncidentChange) {
  const before = await readIncident(incidentId);
  assertNotReached(before, kind);
  await changeIncident(incidentId, kind);
  const { after, confirmError } = await readBack(() => readIncident(incidentId));
  return jsonResult({
    ok: true,
    incidentId,
    name: before["name"] ?? null,
    previousMilestone: before["current_milestone"] ?? null,
    milestone: after?.["current_milestone"] ?? null,
    confirmed: hasReached(after, PHASE_OF[kind]) === true,
    ...(confirmError === undefined ? {} : { confirmError }),
  });
}

const incidentScope = (p: IncidentArgs) => ({ kind: "incident", value: p.incidentId });
const preState = async (p: IncidentArgs) => shapeIncident(await readIncident(p.incidentId));

export function registerFirehydrantTools(
  server: ConsentServer & { tool: (...args: never) => unknown },
): void {
  const reg = createZodToolRegistrar(createRegisterSimpleTool(server));
  const registerWriteTool = createWriteToolRegistrar(server, {
    connector: "firehydrant",
    scopeEnv: "NIMBUS_MCP_FIREHYDRANT_WRITE_SCOPE",
    scopeKinds: ["incident"],
  });

  reg(
    "firehydrant_incidents_list",
    "List FireHydrant incidents, one page (`GET /v1/incidents`): `perPage` 1 to 200 (default 50), `page` from 1, optionally only those updated after or before a time, or matching `query`. Each has its id, number, name, severity, priority, milestones, services, environments, tags and tickets. The people FireHydrant names on an incident are left out. `pagination` holds the page counts.",
    z.object({
      page: z.number().int().min(1).optional(),
      perPage: z.number().int().min(1).max(200).optional(),
      updatedAfter: instant.optional(),
      updatedBefore: instant.optional(),
      query: z.string().min(1).max(200).optional(),
    }),
    async (p) => {
      const query = new URLSearchParams({
        page: String(p.page ?? 1),
        per_page: String(p.perPage ?? 50),
      });
      if (p.updatedAfter !== undefined) query.set("updated_after", p.updatedAfter);
      if (p.updatedBefore !== undefined) query.set("updated_before", p.updatedBefore);
      if (p.query !== undefined) query.set("query", p.query);
      const reply = await listIncidents(query);
      if (!Array.isArray(reply["data"])) throw new Error("FireHydrant: malformed response");
      return jsonResult({
        incidents: arrayOf(reply["data"]).map(shapeIncident),
        pagination: pick(reply["pagination"], ["count", "page", "items", "pages", "next"]),
      });
    },
  );

  reg(
    "firehydrant_incident_get",
    "Read one FireHydrant incident by id (`GET /v1/incidents/{id}`), in the form `firehydrant_incidents_list` gives. The people FireHydrant names on it are left out.",
    incidentArgs,
    async (p) => jsonResult(shapeIncident(await readIncident(p.incidentId))),
  );

  registerWriteTool(
    "firehydrant_incident_resolve",
    {
      mutates: "firehydrant.incident.resolve",
      // No tool here reopens an incident.
      recoverable: false,
      capturePreState: preState,
      scopeTargetOf: incidentScope,
    },
    "Resolve one FireHydrant incident (`PUT /v1/incidents/{id}/resolve`). Refused when a milestone of its post-incident or closed phase already has a time. Status page subscribers are not emailed. No tool here reopens it. `confirmed` is true only when a read after the write shows such a milestone.",
    incidentArgs,
    (p) => change(p, "resolve"),
  );

  registerWriteTool(
    "firehydrant_incident_close",
    {
      mutates: "firehydrant.incident.close",
      recoverable: false,
      capturePreState: preState,
      scopeTargetOf: incidentScope,
    },
    "Close one FireHydrant incident (`PUT /v1/incidents/{id}/close`); an incident is normally resolved first. Refused when a milestone of its closed phase already has a time. Status page subscribers are not emailed. FireHydrant's documentation says a close can also close child incidents, without saying when. No tool here reopens it. `confirmed` is true only when a read after the write shows a closed milestone.",
    incidentArgs,
    (p) => change(p, "close"),
  );
}
