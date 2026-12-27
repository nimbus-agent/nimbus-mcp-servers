// What the CloudHealth budget write tests share: a budget API that answers, and what it was sent.

import {
  approvedStandaloneWrite,
  type FetchStub,
} from "../../../scripts/connector-tool-harness.ts";
import { registerCloudhealthTools } from "../src/tools.ts";
import {
  BUDGET_ID,
  calls,
  configured,
  type GraphqlRequest,
  graphqlOf,
  MONTHS_2026,
  RAW_BUDGET,
  stubGraphql,
} from "./fixtures.ts";

export const SCOPE_ENV = "NIMBUS_MCP_CLOUDHEALTH_WRITE_SCOPE";
export const OTHER_ID = BUDGET_ID.replace("5b3f", "5b3e");

export const year = (amount: number, extra: Record<string, string> = {}) =>
  MONTHS_2026.map((month) => ({ month, amount, ...extra }));
export const CREATE = {
  name: "Platform",
  cloud: "AWS",
  fiscalStart: "2026-01",
  entries: year(100),
};

let open: FetchStub | undefined;

/** Keeps `stub` as the one that `restoreFetch` takes away again. */
export function use(stub: FetchStub): FetchStub {
  open = stub;
  return stub;
}

export function restoreFetch(): void {
  open?.restore();
  open = undefined;
}

interface Replies {
  readonly read?: unknown;
  readonly created?: unknown;
  readonly updated?: unknown;
  readonly deleted?: unknown;
}

export function serve({
  read = RAW_BUDGET,
  created = RAW_BUDGET,
  updated,
  deleted = true,
}: Replies = {}): FetchStub {
  restoreFetch();
  const stub = stubGraphql(({ query }: GraphqlRequest) => {
    if (query.includes("createBudget")) return { createBudget: created };
    if (query.includes("updateBudget")) {
      // By default CloudHealth answers with the budget as the update leaves it.
      const after = { ...(read as Record<string, unknown>), ...inputOf(stub) };
      return { updateBudget: updated ?? after };
    }
    if (query.includes("delete(")) return { delete: deleted };
    return { node: read };
  });
  return use(stub);
}

/** The kind of each request but the logins. */
export const trace = (stub: FetchStub) =>
  calls(stub).map((c) => /createBudget|updateBudget|delete\(|node\(/.exec(graphqlOf(c).query)?.[0]);

/** The document of the last request. */
export const lastDocument = (stub: FetchStub) => graphqlOf(calls(stub).at(-1)).query;

/** The `input` literal of the last request, read back as GraphQL reads it. */
export function inputOf(stub: FetchStub): Record<string, unknown> {
  const text = /input: (\{.*\})\) \{ id/s.exec(lastDocument(stub))?.[1] ?? "null";
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[^"]+/g) ?? [];
  const json = tokens
    .map((t) =>
      t.startsWith('"')
        ? t
        : t.replace(/([A-Za-z_]\w*)(\s*:)?/g, (word: string, name: string, colon?: string) =>
            colon !== undefined || !/^(true|false|null)$/.test(name)
              ? `"${name}"${colon ?? ""}`
              : word,
          ),
    )
    .join("");
  return JSON.parse(json) as Record<string, unknown>;
}

export const standalone = (scope: string, tool: string, args: Record<string, unknown>) =>
  configured(() =>
    approvedStandaloneWrite(
      (server: never) => registerCloudhealthTools(server),
      { [SCOPE_ENV]: scope },
      tool,
      args,
    ),
  );
