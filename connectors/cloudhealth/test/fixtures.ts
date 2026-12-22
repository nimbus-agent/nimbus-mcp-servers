/**
 * Replies shaped as CloudHealth's published documentation shows them (read 2026-12-22), and the
 * set-up every CloudHealth tool test shares. UNVERIFIED against a live account.
 */
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { registerCloudhealthToolsWith } from "../src/tools.ts";

export const API_KEY = "ch-api-key-0001";
export const TOKEN = "ch-access-token";

/** 2026-12-22T10:00:00Z. */
export const NOW = Date.UTC(2026, 11, 22, 10);

/** A person's CRN, as CloudHealth writes it: it may never appear in an answer or a record. */
export const USER = "crn:1:user/212605";

export const REST = "https://chapi.cloudhealthtech.com";
export const GRAPHQL = "https://apps.cloudhealthtech.com/graphql";

export function toolsAt(nowMs: number = NOW): CapturedTools {
  return captureTools((server: never) =>
    registerCloudhealthToolsWith(server, { now: () => nowMs }),
  );
}

export function configured<T>(fn: () => Promise<T>): Promise<T> {
  return withEnv({ CLOUDHEALTH_API_KEY: API_KEY }, fn);
}

export interface GraphqlRequest {
  readonly query: string;
  readonly variables: Record<string, unknown>;
}

export function graphqlOf(req: RecordedRequest | undefined): GraphqlRequest {
  return JSON.parse(req?.body ?? "null") as GraphqlRequest;
}

export const isLogin = (req: RecordedRequest): boolean =>
  req.url === GRAPHQL && graphqlOf(req).query.includes("loginAPI");

export const LOGIN = JSON.stringify({ data: { loginAPI: { accessToken: TOKEN } } });

/** Every request but the logins. */
export function calls(stub: FetchStub): RecordedRequest[] {
  return stub.calls.filter((c) => !isLogin(c));
}

/** Answers a login, then hands every other GraphQL request to `answer`, which returns its `data`. */
export function stubGraphql(
  answer: (req: GraphqlRequest) => unknown,
  login: StubReply = LOGIN,
): FetchStub {
  return stubFetch((req) =>
    isLogin(req) ? login : JSON.stringify({ data: answer(graphqlOf(req)) }),
  );
}

/** A member of a report's dimension. */
export const member = (name: string, label: string) => ({ label, name });

/** The member CloudHealth leads each dimension with: its cells sum the others. */
export const TOTAL = member("total", "Total");

/** A cost report's reply. */
export const report = (dimensions: readonly Record<string, unknown>[], data: unknown) => ({
  report: "Cost History",
  dimensions,
  measures: [{ name: "cost", label: "Cost ($)" }],
  data,
  updated_at: "2026-12-22T03:08:40+00:00",
  status: "ok",
});

export const ANOMALY_ID =
  "crn:1:cost-anomaly/customer=1|cloudRegion=us-east-1|service=AWSCertificateManager|usageAccountId=123456|start=2021-11-01T00:00:00Z";

/** A cost anomaly as the documentation shows it, with the people it names. */
export const RAW_ANOMALY = {
  __typename: "CostAnomaly",
  id: ANOMALY_ID,
  accountId: "crn:1:aws-account/123456",
  accountName: "Production",
  cloud: "aws",
  startDate: "2021-11-01T00:00:00Z",
  endDate: null,
  duration: -1,
  cost: 400,
  costImpact: 371.82,
  costImpactPercentage: 86.14,
  status: "active",
  costAnomalyFeedback: [
    {
      feedback: "YES",
      id: `crn:1:cost-anomaly-feedback/customer=1|service=AWSCertificateManager|${USER}`,
      createdBy: USER,
      createdAt: "2021-12-20T15:08:59Z",
    },
  ],
  dimensions: [
    { name: "service", value: "AWSCertificateManager" },
    { name: "cloudRegion", value: "us-east-1" },
  ],
};

export const BUDGET_ID = "crn:17748:budget/5b3f39df-390b-4913-93f2-859dccd1cee9";

/** The 12 months of 2026. */
export const MONTHS_2026 = Array.from(
  { length: 12 },
  (_, i) => `2026-${String(i + 1).padStart(2, "0")}`,
);

/** A budget split by a perspective, as the documentation shows one, with the person who made it. */
export const RAW_BUDGET = {
  __typename: "Budget",
  id: BUDGET_ID,
  cloud: "AWS",
  name: "Platform",
  useAmortization: true,
  isActive: true,
  fiscalStart: "2026-01",
  fiscalEnd: "2026-12",
  type: "CATEGORIZED",
  useRollover: false,
  createdBy: "jane.doe",
  data: MONTHS_2026.flatMap((period) => [
    { period, amount: 1000.5, perspectiveId: "p1", perspectiveGroupId: "web" },
    { period, amount: 200, perspectiveId: "p1", perspectiveGroupId: "db" },
  ]),
};
