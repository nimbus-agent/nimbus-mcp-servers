/** Microsoft Graph requests for OneDrive. */

import { resolveUrlWithBase } from "../../../../shared/fetch-bearer-json.ts";
import { guardedFetch } from "../../../../shared/guarded-fetch.ts";

export const GRAPH = "https://graph.microsoft.com/v1.0";

export async function graphRequest(
  token: string,
  pathOrUrl: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; json: unknown; text: string; bytes: number }> {
  const url = resolveUrlWithBase(GRAPH, pathOrUrl);
  const mergedHeaders = new Headers({ Authorization: `Bearer ${token}` });
  if (init?.headers !== undefined) {
    const extra = new Headers(init.headers);
    for (const [k, v] of extra) {
      mergedHeaders.set(k, v);
    }
  }
  const res = await guardedFetch("Graph", url, {
    ...init,
    headers: mergedHeaders,
  });
  const buf = await res.arrayBuffer();
  const text = new TextDecoder("utf-8", { fatal: false }).decode(buf);
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    json = null;
  }
  return { ok: res.ok, status: res.status, json, text, bytes: buf.byteLength };
}
