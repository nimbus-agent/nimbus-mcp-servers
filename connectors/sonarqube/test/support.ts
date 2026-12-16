import { expect } from "bun:test";
import {
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests } from "../../../shared/connector-mode.ts";

export const MARKER = "SECRET-MARKER-9f3a";
export const TRANSITION_URL = "https://sonarcloud.io/api/issues/do_transition";
export const CHANGE_URL = "https://sonarcloud.io/api/hotspots/change_status";

export const ISSUE = {
  key: "AX1",
  rule: "typescript:S5332",
  project: "acme",
  issueStatus: "OPEN",
  status: "OPEN",
  author: "someone@example.com",
  assignee: "other@example.com",
  message: "not returned",
};
export const ISSUE_AFTER = {
  ...ISSUE,
  issueStatus: "ACCEPTED",
  status: "RESOLVED",
  resolution: "WONTFIX",
};
export const HOTSPOT = {
  key: "HS1",
  status: "TO_REVIEW",
  component: { key: "acme:src/a.ts", path: "src/a.ts", name: "a.ts" },
  project: { key: "acme", name: "Acme" },
  rule: {
    key: "ts:S5332",
    name: "Clear text",
    securityCategory: "others",
    vulnerabilityProbability: "LOW",
    riskDescription: "dropped",
  },
  line: 12,
  message: "Make sure this is safe",
  creationDate: "2026-01-01T00:00:00+0000",
  updateDate: "2026-02-01T00:00:00+0000",
  author: "someone@example.com",
  assignee: "other@example.com",
  changelog: [{ user: "x" }],
  comment: [{ markdown: "c" }],
  users: [{ login: "u" }],
};
export const HOTSPOT_REVIEWED = { ...HOTSPOT, status: "REVIEWED", resolution: "SAFE" };

let http: FetchStub | undefined;

export function serve(
  reply: StubReply | ((req: RecordedRequest) => StubReply | undefined),
): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

/** Restore fetch and the connector mode; call from afterEach. */
export function cleanup(): void {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
}

export const cloud = (fn: () => Promise<void>, extra: Record<string, string | undefined> = {}) =>
  withEnv({ SONARQUBE_TOKEN: "squ_test", SONARQUBE_URL: undefined, ...extra }, fn);

export function form(req: RecordedRequest | undefined): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(req?.body ?? ""));
}

/** Resolves a rejected promise to its Error, failing the test if it did not reject with one. */
export async function errorOf(p: Promise<unknown>): Promise<Error> {
  const e = await p.catch((error_: unknown) => error_);
  expect(e).toBeInstanceOf(Error);
  return e as Error;
}
