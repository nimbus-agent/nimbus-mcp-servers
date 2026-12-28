import { capText } from "../../../shared/cap-text.ts";
import { capped } from "../../../shared/capped-list.ts";
import { listOrEmpty, pick, strings } from "../../../shared/json-reply.ts";
import { asRecord } from "../../../shared/search-filter.ts";

const MAX_LISTED = 50;
const MAX_TEXT = 16_384;

/** How far an incident has come, as far as the two writes care. */
export type ClosingPhase = "post_incident" | "closed";

const SCALARS = [
  "id",
  "number",
  "name",
  "severity",
  "priority",
  "current_milestone",
  "active",
  "created_at",
  "started_at",
  "incident_url",
] as const;

const TEXTS = ["summary", "customer_impact_summary", "description"] as const;

function namesOf(value: unknown): string[] {
  return strings(listOrEmpty(value).map((v) => asRecord(v)?.["name"]));
}

/**
 * An incident as this connector shows it. FireHydrant's own entity names people with their email
 * addresses in many places (creator, roles, notes, milestones), so it is built from the fields
 * wanted here and never by removing the unwanted ones.
 */
export function shapeIncident(raw: unknown): Record<string, unknown> {
  const incident = asRecord(raw) ?? {};
  const phases = listOrEmpty(incident["lifecycle_phases"]).map((p) => ({
    ...pick(p, ["name", "type", "position"]),
    milestones: listOrEmpty(asRecord(p)?.["milestones"]).map((m) =>
      pick(m, ["name", "slug", "occurred_at"]),
    ),
  }));
  const tickets = listOrEmpty(incident["incident_tickets"]).map((t) =>
    pick(t, ["summary", "state", "type"]),
  );
  return {
    ...pick(incident, SCALARS),
    ...Object.fromEntries(TEXTS.map((key) => [key, capText(incident[key], MAX_TEXT)])),
    ...capped("tags", strings(incident["tag_list"]), MAX_LISTED),
    ...capped("services", namesOf(incident["services"]), MAX_LISTED),
    ...capped("environments", namesOf(incident["environments"]), MAX_LISTED),
    ...capped("tickets", tickets, MAX_LISTED),
    lifecycle_phases: phases,
  };
}

/** `Post-Incident`, `post_incident` and `postincident` are one phase. */
function phaseKey(value: unknown): string {
  return typeof value === "string" ? value.toLowerCase().replace(/[^a-z]/g, "") : "";
}

function phaseOf(raw: unknown): ClosingPhase | undefined {
  const phase = asRecord(raw);
  for (const key of [phaseKey(phase?.["type"]), phaseKey(phase?.["name"])]) {
    if (key === "postincident") return "post_incident";
    if (key === "closed") return "closed";
  }
  return undefined;
}

/**
 * Whether the incident has reached `phase` or a later one, by the times in its own lifecycle: an
 * organisation can add and rename milestones, so none is looked for by name. `undefined` when the
 * lifecycle does not have the phase, since then nothing can be said.
 */
export function hasReached(raw: unknown, phase: ClosingPhase): boolean | undefined {
  const phases = listOrEmpty(asRecord(raw)?.["lifecycle_phases"]);
  const found = phases.filter((p) => phaseOf(p) === phase);
  if (found.length === 0) return undefined;
  const counted = phases.filter((p) => {
    const kind = phaseOf(p);
    return kind === phase || (phase === "post_incident" && kind === "closed");
  });
  return counted.some((p) =>
    listOrEmpty(asRecord(p)?.["milestones"]).some((m) => {
      const at = asRecord(m)?.["occurred_at"];
      return typeof at === "string" && at !== "";
    }),
  );
}
