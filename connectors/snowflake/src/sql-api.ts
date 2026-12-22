/** Running SQL statements through the Snowflake SQL API and reading their rows. */

import { requiredEnv } from "../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { asRecord } from "../../../shared/search-filter.ts";

function authHeader(): Record<string, string> {
  return {
    Authorization: `Bearer ${requiredEnv("SNOWFLAKE_TOKEN")}`,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

/**
 * POST a single SQL statement to the Snowflake SQL REST API (`/api/v2/statements`) with the
 * connector's Bearer auth. Returns the parsed JSON response; throws on a non-OK status. Shared by
 * the read-only `fetchTables` path and the HITL-gated write tools so auth/transport stays in one place.
 */
export async function executeStatement(statement: string): Promise<unknown> {
  const url = `https://${requiredEnv("SNOWFLAKE_ACCOUNT")}.snowflakecomputing.com/api/v2/statements`;
  // guardedFetch: the Bearer token must never follow a redirect to another origin, and a redirect
  // on this POST (which may be a write) is refused rather than replayed.
  const res = await guardedFetch("Snowflake", url, {
    method: "POST",
    headers: authHeader(),
    body: JSON.stringify({ statement, timeout: 60 }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Snowflake ${String(res.status)}: ${text.slice(0, 400)}`);
  }
  return JSON.parse(text) as unknown;
}

export function rowsFromStatementsResponse(parsed: unknown): Record<string, unknown>[] {
  const root = asRecord(parsed);
  const meta = asRecord(root?.["resultSetMetaData"]);
  const rowType = Array.isArray(meta?.["rowType"]) ? meta["rowType"] : [];
  const names = rowType.map(
    (c) => (asRecord(c)?.["name"] as string | undefined)?.toLowerCase() ?? "",
  );
  const data = Array.isArray(root?.["data"]) ? root["data"] : [];
  const out: Record<string, unknown>[] = [];
  for (const rr of data) {
    if (!Array.isArray(rr)) continue;
    const obj: Record<string, unknown> = {};
    names.forEach((name, i) => {
      if (name !== "") obj[name] = rr[i];
    });
    if (typeof obj["row_count"] === "string" && obj["row_count"] !== "") {
      obj["row_count"] = Number(obj["row_count"]);
    }
    out.push(obj);
  }
  return out;
}
