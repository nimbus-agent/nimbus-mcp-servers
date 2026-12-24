import { z } from "zod";
import { createAccessTokenCache } from "../../../shared/access-token-cache.ts";
import { optionalEnv, requiredEnv } from "../../../shared/env-json-api.ts";
import { postGraphql } from "../../../shared/graphql-json.ts";
import { guardedFetch } from "../../../shared/guarded-fetch.ts";
import { searchToolInputSchema } from "../../../shared/mcp-search-tool.ts";
import { mcpJsonResult as jsonResult } from "../../../shared/mcp-tool-kit.ts";
import type { ZodToolRegistrar } from "../../../shared/run-read-only-mcp-connector.ts";
import { asObjectish } from "../../../shared/search-filter.ts";
import { filterWizIssues } from "./search-filter.ts";

const DEFAULT_API = "https://api.app.wiz.io/graphql";
const DEFAULT_AUTH = "https://auth.app.wiz.io/oauth/token";
const SEVERITIES = ["INFORMATIONAL", "LOW", "MEDIUM", "HIGH", "CRITICAL"] as const;
const STATUSES = ["OPEN", "IN_PROGRESS", "RESOLVED", "REJECTED"] as const;

function apiUrl(): string {
  return optionalEnv("WIZ_API_URL", DEFAULT_API);
}

function authUrl(): string {
  return optionalEnv("WIZ_AUTH_URL", DEFAULT_AUTH);
}

/** OAuth2 client-credentials against the Wiz auth endpoint. */
const getToken = createAccessTokenCache({
  label: "Wiz auth",
  exchange: async () => {
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: requiredEnv("WIZ_CLIENT_ID"),
      client_secret: requiredEnv("WIZ_CLIENT_SECRET"),
      audience: "wiz-api",
    });
    // A 3xx on this POST is refused: the client secret must never be replayed to a redirect target.
    const res = await guardedFetch(
      "Wiz",
      authUrl(),
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      },
      // A token exchange changes nothing in Wiz, so its refusal is worded as a read's.
      { requireSecureBase: false, read: true },
    );
    return { ok: res.ok, status: res.status, text: await res.text() };
  },
});

/** Forget the exchanged token. Tests only: the cache otherwise outlives the test that filled it. */
export function __resetWizTokenForTests(): void {
  getToken.clear();
}

async function wizGraphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const token = await getToken();
  return postGraphql<T>({
    url: apiUrl(),
    label: "Wiz",
    headers: { Authorization: `Bearer ${token}` },
    query,
    variables,
    // Every operation this connector sends is a query.
    read: true,
  });
}

// Wiz's schema is not public. These are the root, filters and fields that published Wiz clients ask for (Palo Alto's
// Cortex XSOAR, Elastic's and Port's integrations). The aliases keep the reply's names: `issues` and `entity`.
const ISSUES_QUERY = `
query Issues($first: Int, $after: String, $filterBy: IssueFilters) {
  issues: issuesV2(first: $first, after: $after, filterBy: $filterBy) {
    nodes {
      id
      sourceRule {
        __typename
        ... on Control { id name description resolutionRecommendation }
        ... on CloudEventRule { id name description }
        ... on CloudConfigurationRule { id name description remediationInstructions }
      }
      severity
      status
      type
      createdAt
      updatedAt
      resolvedAt
      entity: entitySnapshot { id name type }
      projects { id name slug }
    }
    pageInfo { hasNextPage endCursor }
  }
}
`;

interface IssuesPage {
  readonly issues: {
    readonly nodes: readonly unknown[];
    readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null };
  };
}

/** An issue's description and remediation are its rule's: lift them to the issue, where callers read them. */
function withRuleText(node: unknown): unknown {
  const issue = asObjectish(node);
  if (issue === undefined) {
    return node;
  }
  const rule = asObjectish(issue["sourceRule"]) ?? {};
  return {
    ...issue,
    description: rule["description"] ?? null,
    remediation: rule["resolutionRecommendation"] ?? rule["remediationInstructions"] ?? null,
  };
}

async function fetchIssues(
  first: number,
  filterBy: Record<string, unknown>,
): Promise<IssuesPage["issues"]> {
  const { issues } = await wizGraphql<IssuesPage>(ISSUES_QUERY, { first, after: null, filterBy });
  return { ...issues, nodes: issues.nodes.map(withRuleText) };
}

/** Tool names exposed by this connector — for contract/introspection tests. */
export const WIZ_TOOL_NAMES = ["wiz_get", "wiz_list", "wiz_search"] as const;

export function registerWizTools(reg: ZodToolRegistrar): void {
  reg(
    "wiz_list",
    "List Wiz issues. Filters map to the `IssueFilters` GraphQL input — severity, status, and entity type are all optional. Defaults to open issues across all severities, capped at 100.",
    z.object({
      severity: z.array(z.enum(SEVERITIES)).min(1).optional(),
      status: z.array(z.enum(STATUSES)).min(1).optional(),
      entityType: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    async (p) => {
      const filterBy: Record<string, unknown> = {};
      filterBy["status"] = p.status ?? ["OPEN"];
      if (p.severity !== undefined && p.severity.length > 0) {
        filterBy["severity"] = p.severity;
      }
      if (p.entityType !== undefined) {
        filterBy["relatedEntity"] = { type: [p.entityType] };
      }
      return jsonResult(await fetchIssues(p.limit ?? 100, filterBy));
    },
  );

  reg(
    "wiz_get",
    "Fetch one Wiz issue by its id. Throws when no match is found.",
    z.object({
      issueId: z.string().min(1),
    }),
    async (p) => {
      const [issue] = (await fetchIssues(1, { id: p.issueId })).nodes;
      if (issue === undefined || issue === null) {
        throw new Error(`Wiz: issue ${p.issueId} not found`);
      }
      return jsonResult(issue);
    },
  );

  reg(
    "wiz_search",
    "Substring search across open issues. Matches the query against `sourceRule.name`, `description`, `entity.name`, `entity.type`, and project names (case-insensitive). Returns a `{ matches: [...] }` envelope.",
    searchToolInputSchema(200),
    async (p) => {
      const { nodes } = await fetchIssues(500, { status: ["OPEN"] });
      const matches = filterWizIssues(nodes, { query: p.query, limit: p.limit });
      return jsonResult({ matches });
    },
  );
}
