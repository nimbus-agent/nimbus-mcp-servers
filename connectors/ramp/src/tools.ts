import { z } from "zod";
import { createAccessTokenCache } from "../../../shared/access-token-cache.ts";
import { requiredEnv } from "../../../shared/env-json-api.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { searchToolInputSchema } from "../../../shared/mcp-search-tool.ts";
import {
  encodeBasicAuthHeader,
  mcpJsonResult as jsonResult,
} from "../../../shared/mcp-tool-kit.ts";
import type { ZodToolRegistrar } from "../../../shared/run-read-only-mcp-connector.ts";
import { filterRampTransactions } from "./search-filter.ts";

const BASE = "https://api.ramp.com";
const TOKEN_PATH = "/developer/v1/token";
const TOKEN_SCOPE = "transactions:read";

/** OAuth2 client-credentials against Ramp's token endpoint. */
const token = createAccessTokenCache({
  label: "Ramp token exchange",
  exchange: async () => {
    const clientId = requiredEnv("RAMP_CLIENT_ID");
    const clientSecret = requiredEnv("RAMP_CLIENT_SECRET");
    const body = new URLSearchParams({ grant_type: "client_credentials", scope: TOKEN_SCOPE });
    // A 3xx on this POST is refused: the client secret must never be replayed to a redirect target.
    const res = await guardedFetch(
      "Ramp",
      `${BASE}${TOKEN_PATH}`,
      {
        method: "POST",
        headers: {
          Authorization: encodeBasicAuthHeader(clientId, clientSecret),
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json",
        },
        body: body.toString(),
      },
      // A token exchange changes nothing in Ramp, so its refusal is worded as a read's.
      { read: true },
    );
    return { ok: res.ok, status: res.status, text: await res.text() };
  },
});

/** Forget the exchanged token. Tests only: the cache otherwise outlives the test that filled it. */
export function __resetRampTokenForTests(): void {
  token.clear();
}

async function rampGet(path: string): Promise<unknown> {
  const t = await token();
  const res = await guardedFetch("Ramp", `${BASE}${path}`, {
    headers: { Authorization: `Bearer ${t}`, Accept: "application/json" },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Ramp ${String(res.status)}: ${text.slice(0, 400)}`);
  }
  return JSON.parse(text) as unknown;
}

function transactionsFrom(root: unknown): unknown[] {
  const data = (root as { data?: unknown } | null)?.data;
  return Array.isArray(data) ? data : [];
}

/** Tool names exposed by this connector — for contract/introspection tests. */
export const RAMP_TOOL_NAMES = ["ramp_get", "ramp_list", "ramp_search"] as const;

export function registerRampTools(reg: ZodToolRegistrar): void {
  reg(
    "ramp_list",
    "List Ramp card transactions (GET /developer/v1/transactions?page_size=N). The connector exchanges its OAuth2 client-credentials for a bearer token (POST /developer/v1/token, HTTP Basic auth, transactions:read scope) and caches it for the process. `limit` (default 100, max 100) caps page_size of the single first-page request. Returns the `.data` array — each transaction is { id, amount, currency_code, merchant_name, card_holder, state, sk_category_name, user_transaction_time, memo, ... }.",
    z.object({
      limit: z.number().int().min(1).max(100).optional(),
    }),
    async (p) => {
      const root = await rampGet(`/developer/v1/transactions?page_size=${String(p.limit ?? 100)}`);
      return jsonResult(transactionsFrom(root));
    },
  );

  reg(
    "ramp_get",
    "Fetch one Ramp transaction by its id (GET /developer/v1/transactions/{id}). Returns the transaction object directly. Throws when no transaction with that id exists.",
    z.object({
      id: z.string().min(1),
    }),
    async (p) => {
      return jsonResult(await rampGet(`/developer/v1/transactions/${encodeURIComponent(p.id)}`));
    },
  );

  reg(
    "ramp_search",
    "Substring search across the first page of Ramp transactions. Matches the query (case-insensitive) against merchant name, category, state, currency, memo, and the card holder name/department. Returns a `{ matches: [...] }` envelope.",
    searchToolInputSchema(100),
    async (p) => {
      const root = await rampGet("/developer/v1/transactions?page_size=100");
      const matches = filterRampTransactions(transactionsFrom(root), {
        query: p.query,
        limit: p.limit,
      });
      return jsonResult({ matches });
    },
  );
}
