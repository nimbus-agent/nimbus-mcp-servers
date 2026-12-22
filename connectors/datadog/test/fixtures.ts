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
