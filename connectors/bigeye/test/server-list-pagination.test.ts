import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerBigeyeTools } from "../src/server.ts";

// These cases assert the TOOL SURFACE, not the consent gate. Gateway mode is the shape they were
// written against: the connector registers everything and executor.ts (I2) is the gate. Reset on
// BOTH sides — bun test runs many files in ONE process.
let tools: CapturedTools;
let http: FetchStub | undefined;

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerBigeyeTools);
});
afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

/** A `GetIssuesResponse`: `{ issue: [...], paginationInfo }` (docs.bigeye.com IssueService_GetIssues). */
function issuesPage(ids: readonly number[], nextCursor?: string): string {
  return JSON.stringify({
    issue: ids.map((id) => ({ id })),
    paginationInfo: nextCursor === undefined ? {} : { nextCursor },
  });
}

async function list(args: unknown): Promise<{ items: unknown[]; nextCursor: string | null }> {
  let out: unknown;
  await withEnv(
    { BIGEYE_BASE_URL: "https://bigeye.example.com", BIGEYE_API_KEY: "key" },
    async () => {
      out = await tools.callJson("bigeye_list", args);
    },
  );
  return out as { items: unknown[]; nextCursor: string | null };
}

describe("bigeye_list pages through POST /api/v1/issues/fetch", () => {
  it("POSTs the documented body (pageSize, no pageCursor on the first page) with apikey auth", async () => {
    http = stubFetch(issuesPage([1, 2], "page-2"));
    const out = await list({ limit: 2, cursor: null });

    expect(out.items).toHaveLength(2);
    expect(out.nextCursor).toBe("page-2");
    expect(`${http.only.method} ${http.only.url}`).toBe(
      "POST https://bigeye.example.com/api/v1/issues/fetch",
    );
    expect(http.only.headers["authorization"]).toBe("apikey key");
    expect(http.only.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(http.only.body ?? "null")).toEqual({ pageSize: 2 });
  });

  it("threads the given cursor as pageCursor and stops when paginationInfo has no nextCursor", async () => {
    http = stubFetch(issuesPage([3]));
    const out = await list({ limit: 2, cursor: "page-2" });

    expect(out.nextCursor).toBeNull();
    expect(JSON.parse(http.only.body ?? "null")).toEqual({ pageSize: 2, pageCursor: "page-2" });
  });

  it("stops on an empty nextCursor, and on a nextCursor equal to the one it was given", async () => {
    http = stubFetch(issuesPage([3], ""));
    expect((await list({ cursor: "page-2" })).nextCursor).toBeNull();
    http.restore();
    http = stubFetch(issuesPage([3], "page-2"));
    expect((await list({ cursor: "page-2" })).nextCursor).toBeNull();
  });

  it("asks for 200 by default", async () => {
    http = stubFetch(issuesPage([]));
    await list({});
    expect(JSON.parse(http.only.body ?? "null")).toEqual({ pageSize: 200 });
  });
});
