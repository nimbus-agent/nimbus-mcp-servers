/**
 * Replies shaped as Flexera's published OpenAPI files show them (read 2026-12-22), and the set-up
 * every Flexera tool test shares. UNVERIFIED against a live account.
 */
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { registerFlexeraToolsWith } from "../src/tools.ts";

export const REFRESH_TOKEN = "flexera-refresh-0001";
export const TOKEN = "flexera-access-token";
export const ORG = "1105";

/** 2026-12-22T10:00:00Z. */
export const NOW = Date.UTC(2026, 11, 22, 10);

/** What a person wrote or is: it may never appear in an answer or a record. */
export const PERSON = "jane.doe@example.com";

export const LOGIN_URL = "https://login.flexera.com/oidc/token";
export const OPTIMA = "https://api.optima.flexeraeng.com";
export const ONE = "https://api.flexera.com";
export const BUDGETS_URL = `${ONE}/finops-analytics/v1/orgs/${ORG}/budgets`;
export const RECOMMENDATIONS_URL = `${OPTIMA}/recommendations/orgs/${ORG}/recommendations`;

export const LOGIN = JSON.stringify({
  access_token: TOKEN,
  expires_in: 3600,
  refresh_token: REFRESH_TOKEN,
  token_type: "Bearer",
});

export const ENV = { FLEXERA_REFRESH_TOKEN: REFRESH_TOKEN, FLEXERA_ORG_ID: ORG };

export function configured<T>(fn: () => Promise<T>): Promise<T> {
  return withEnv({ ...ENV, FLEXERA_REGION: undefined }, fn);
}

export function toolsAt(nowMs: number = NOW): CapturedTools {
  return captureTools((server: never) => registerFlexeraToolsWith(server, { now: () => nowMs }));
}

export const call = (tool: string, args: Record<string, unknown> = {}): Promise<unknown> =>
  configured(() => toolsAt().callJson(tool, args));

export const standalone = (scope: string, tool: string, args: Record<string, unknown>) =>
  configured(() =>
    approvedStandaloneWrite(
      (server: never) => registerFlexeraToolsWith(server, { now: () => NOW }),
      { NIMBUS_MCP_FLEXERA_WRITE_SCOPE: scope },
      tool,
      args,
    ),
  );

export const isLogin = (req: RecordedRequest): boolean => req.url.includes("/oidc/token");

/** Every request but the logins. */
export const calls = (stub: FetchStub): RecordedRequest[] => stub.calls.filter((c) => !isLogin(c));

export const bodyOf = (req: RecordedRequest | undefined): Record<string, unknown> =>
  JSON.parse(req?.body ?? "null") as Record<string, unknown>;

export const queryOf = (req: RecordedRequest | undefined): URLSearchParams =>
  new URL(req?.url ?? "https://none.test").searchParams;

/** `value` as the body of a 200. */
export const json = (value: unknown): StubReply => JSON.stringify(value);

/** Answers a login, then hands every other request to `answer`. */
export function serve(answer: (req: RecordedRequest) => StubReply | undefined): FetchStub {
  return stubFetch((req) => (isLogin(req) ? LOGIN : answer(req)));
}

export const CENTERS = [
  {
    id: "bc-root",
    name: "Company",
    description: "All of it",
    href: "/x",
    kind: "optima#billing_center",
  },
  { id: "bc-web", name: "Web", description: "", parent_id: "bc-root", ancestor_ids: ["bc-root"] },
  { id: "bc-lab", name: "Lab", description: "", parent_id: "bc-gone", ancestor_ids: ["bc-gone"] },
];

/** Answers the lists every cost call may read first, then `answer` for the rest. */
export function serveCost(
  answer: (req: RecordedRequest) => StubReply | undefined,
  currency: StubReply = json({ id: "currency_code", kind: "optima#setting", value: "EUR" }),
): FetchStub {
  return serve((req) => {
    if (req.url.endsWith("/billing_centers")) return json(CENTERS);
    if (req.url.endsWith("/settings/currency_code")) return currency;
    return answer(req);
  });
}

export const RECOMMENDATION_ID = "5b06ead5e0dacc007058c784";

export const RAW_RECOMMENDATION = {
  kind: "optima#recommendation",
  id: RECOMMENDATION_ID,
  recommendation: "Delete unused volume",
  type: "Usage Reduction",
  policySet: "Unused Volumes",
  vendor: "AWS",
  accountID: "123456789012",
  accountName: "prod",
  service: "AmazonEC2",
  region: "us-east-1",
  resourceID: "vol-0abc",
  resourceType: "gp3",
  resourceGroup: "",
  databaseEngine: "",
  billingCenterID: "bc-root",
  billingCenterName: "Company",
  savings: 41.5,
  quantityToPurchase: 0,
  incidentID: "inc-1",
  createdAt: "2026-12-01T00:00:00Z",
  updatedAt: "2026-12-02T00:00:00Z",
  status: "active",
  statusReason: `${PERSON} said so`,
  tags: [`owner=${PERSON}`],
};

export const BUDGET_ID = "0b7e8f0c-1111-4222-8333-944455556666";

const PRINCIPAL = { id: 7, kind: "iam:user", ref: PERSON };

export const RAW_BUDGET = {
  kind: "finops:budget",
  id: BUDGET_ID,
  name: "2026 Q4",
  metric: "cost_amortized_unblended_adj",
  dimensions: ["vendor"],
  yearMonths: ["2026-10", "2026-11", "2026-12"],
  segments: [
    {
      dimensionValues: ["AWS"],
      budgetAmounts: [100.25, 110, 120],
      forecastAmounts: [90, 100.5, 110],
    },
    { dimensionValues: ["GCP"], budgetAmounts: [200, 230, 240] },
  ],
  filter: { type: "not", expression: { type: "equal", dimension: "service", value: "Tax" } },
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-02T00:00:00Z",
  createdBy: PRINCIPAL,
  updatedBy: PRINCIPAL,
};
