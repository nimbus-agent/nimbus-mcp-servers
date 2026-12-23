import { envAuthHeaders } from "../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { jsonOrUndefined, sendChange } from "../../../shared/send-change.ts";

const LABEL = "FireHydrant";
const BASE = "https://api.firehydrant.io/v1";
const MAX_REASON = 300;

const headers = envAuthHeaders({ env: "FIREHYDRANT_API_KEY" });

export type IncidentChange = "resolve" | "close";

/** FireHydrant's own reason for a refused request, where it gave one as text. */
function refusal(status: number, text: string): string {
  const body = asRecord(jsonOrUndefined(text));
  const reason = [body?.["error"], body?.["detail"], body?.["messages"]]
    .flat()
    .filter((r): r is string => typeof r === "string")
    .join("; ")
    .slice(0, MAX_REASON);
  const head = `${LABEL} ${String(status)}`;
  return reason === "" ? head : `${head}: ${reason}`;
}

async function getJson(path: string): Promise<Record<string, unknown>> {
  const res = await guardedFetch(LABEL, `${BASE}${path}`, { headers: headers() });
  const text = await res.text();
  if (!res.ok) throw new Error(refusal(res.status, text));
  const body = asRecord(jsonOrUndefined(text));
  if (body === undefined) throw new Error(`${LABEL}: malformed response`);
  return body;
}

/** One page of incidents, as FireHydrant sent it. */
export function listIncidents(query: URLSearchParams): Promise<Record<string, unknown>> {
  return getJson(`/incidents?${query.toString()}`);
}

/** One incident, as FireHydrant sent it. A reply about any other incident is refused. */
export async function readIncident(incidentId: string): Promise<Record<string, unknown>> {
  const incident = await getJson(`/incidents/${encodeURIComponent(incidentId)}`);
  if (incident["id"] !== incidentId) {
    throw new Error(`${LABEL}: the reply is not about this incident`);
  }
  return incident;
}

/**
 * Resolves or closes one incident. FireHydrant emails status page subscribers unless told not to;
 * this tells it not to.
 */
export async function changeIncident(incidentId: string, change: IncidentChange): Promise<void> {
  const url = `${BASE}/incidents/${encodeURIComponent(incidentId)}/${change}`;
  const init = {
    method: "PUT",
    headers: { ...headers(), "Content-Type": "application/json" },
    body: JSON.stringify({ notify_email_subscribers: false }),
  };
  await sendChange(change, () => guardedFetch(LABEL, url, init), refusal);
}
