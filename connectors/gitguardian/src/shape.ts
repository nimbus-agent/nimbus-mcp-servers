/**
 * shape — the field allow-list, and the security boundary of this connector.
 *
 * GitGuardian's incident and occurrence objects carry values derived from a leaked secret
 * (`secret_hash`, `hmsl_hash`, `secret_id`), the locations of its match (`matches`) and a public
 * link that shows it (`share_url`). Every output here is BUILT from named fields; nothing in the
 * response is spread or passed through, so a field GitGuardian adds later never leaves the server.
 * The guarantee is structural: no value is inspected for secret shapes.
 */

const MAX_DEFAULT = 256;
const MAX_NAME = 200;
const MAX_LONG = 1024;
const MAX_TAGS = 50;

type Raw = Record<string, unknown>;

function plainObject(v: unknown): Raw | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Raw) : null;
}

/** A string, capped at `max`; anything else is null. */
function text(v: unknown, max: number = MAX_DEFAULT): string | null {
  return typeof v === "string" ? v.slice(0, max) : null;
}

function int(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) ? v : null;
}

function flag(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

/** Only the string elements, each capped, at most {@link MAX_TAGS}; a non-array is empty. */
function tagList(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const el of v) {
    if (typeof el !== "string") continue;
    out.push(el.slice(0, MAX_DEFAULT));
    if (out.length === MAX_TAGS) break;
  }
  return out;
}

function shapeDetector(v: unknown): Raw | null {
  const d = plainObject(v);
  if (d === null) return null;
  return {
    name: text(d["name"]),
    display_name: text(d["display_name"]),
    nature: text(d["nature"]),
    family: text(d["family"]),
  };
}

function shapeSource(v: unknown): Raw | null {
  const s = plainObject(v);
  if (s === null) return null;
  return {
    id: int(s["id"]),
    type: text(s["type"]),
    full_name: text(s["full_name"]),
    url: text(s["url"], MAX_LONG),
  };
}

/** One incident, reduced to the allow-listed fields. */
export function shapeIncident(raw: unknown): Raw {
  const r = plainObject(raw) ?? {};
  return {
    id: int(r["id"]),
    date: text(r["date"]),
    status: text(r["status"]),
    severity: text(r["severity"]),
    validity: text(r["validity"]),
    secret_revoked: flag(r["secret_revoked"]),
    occurrences_count: int(r["occurrences_count"]),
    regression: flag(r["regression"]),
    incident_name: text(r["incident_name"], MAX_NAME),
    risk_score: int(r["risk_score"]),
    triggered_at: text(r["triggered_at"]),
    resolved_at: text(r["resolved_at"]),
    ignored_at: text(r["ignored_at"]),
    ignore_reason: text(r["ignore_reason"]),
    assignee_email: text(r["assignee_email"]),
    gitguardian_url: text(r["gitguardian_url"], MAX_LONG),
    tags: tagList(r["tags"]),
    detector: shapeDetector(r["detector"]),
  };
}

/** One occurrence, reduced to the allow-listed fields. */
export function shapeOccurrence(raw: unknown): Raw {
  const r = plainObject(raw) ?? {};
  return {
    id: int(r["id"]),
    incident_id: int(r["incident_id"]),
    kind: text(r["kind"]),
    sha: text(r["sha"]),
    date: text(r["date"]),
    filepath: text(r["filepath"], MAX_LONG),
    presence: text(r["presence"]),
    change_type: text(r["change_type"]),
    url: text(r["url"], MAX_LONG),
    author_name: text(r["author_name"]),
    source: shapeSource(r["source"]),
  };
}
