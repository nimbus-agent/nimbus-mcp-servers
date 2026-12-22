/**
 * Replies shaped as Datadog's published OpenAPI documents them (read 2026-12-22), and the set-up
 * every Datadog tool test shares. UNVERIFIED against a live account.
 */
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { registerDatadogToolsWith } from "../src/tools.ts";

export const BASE = "https://api.datadoghq.com";
export const KEYS = { DD_API_KEY: "dd-api-key", DD_APP_KEY: "dd-app-key" } as const;

/** 2026-12-22T10:00:00Z. */
export const NOW = Date.UTC(2026, 11, 22, 10);

/** People and organization ids Datadog returns: none may ever appear in an answer. */
export const USER_EMAIL = "user@example.com";
export const USER_ID = "00000000-0a0a-0a0a-aaa0-0000000000ff";
export const ORG_ID = 987654321;

export function toolsAt(nowMs: number = NOW): CapturedTools {
  return captureTools((server: never) => registerDatadogToolsWith(server, { now: () => nowMs }));
}

/** `fn` with both keys set and DD_SITE unset, unless `env` says otherwise. */
export function configured<T>(
  fn: () => Promise<T>,
  env: Record<string, string | undefined> = {},
): Promise<T> {
  return withEnv({ ...KEYS, DD_SITE: undefined, ...env }, fn);
}

export function bodyOf(req: RecordedRequest | undefined): unknown {
  return JSON.parse(req?.body ?? "null");
}

export function paramsOf(req: RecordedRequest | undefined): URLSearchParams {
  return new URL(req?.url ?? "https://none.test").searchParams;
}

/** The path of each request, in order, with its method. */
export function trace(stub: FetchStub): string[] {
  return stub.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);
}

const PEOPLE = {
  created_at: 1738258683590,
  created_by: USER_ID,
  updated_at: 1738258683590,
  updated_by: USER_EMAIL,
  org_id: ORG_ID,
};

const service = (tag_value: string) => [{ tag_key: "service", tag_value }];

/** A budget grouped by service: two services in December 2026, one in January 2027. */
export const BUDGET = {
  id: "b_1",
  type: "budget",
  attributes: {
    ...PEOPLE,
    name: "my budget",
    metrics_query: "aws.cost.amortized{service:ec2} by {service}",
    start_month: 202612,
    end_month: 202701,
    total_amount: 1000,
    entries: [
      { month: 202612, amount: 500, tag_filters: service("ec2") },
      { month: 202612, amount: 200, tag_filters: service("s3") },
      { month: 202701, amount: 300, tag_filters: service("ec2") },
    ],
  },
};

/** {@link BUDGET} with `changes` laid over its attributes. */
export function budgetWith(changes: Record<string, unknown>) {
  return { ...BUDGET, attributes: { ...BUDGET.attributes, ...changes } };
}
