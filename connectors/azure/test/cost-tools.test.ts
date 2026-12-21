import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerAzureTools } from "../src/tools.ts";

export const SUB = "00000000-0000-0000-0000-000000000000";
export const SCOPE = `/subscriptions/${SUB}`;
const DAY_MS = 86_400_000;
const SINCE = Date.UTC(2026, 10, 1);
const UNTIL = Date.UTC(2026, 10, 3);
export const SP = {
  AZURE_TENANT_ID: "11111111-1111-1111-1111-111111111111",
  AZURE_CLIENT_ID: "client",
  AZURE_CLIENT_SECRET: "secret-never-shown",
};

let tools: CapturedTools;
let http: FetchStub | undefined;

/** Answer the token request, then hand every ARM request to `arm`. */
export function azure(arm: (req: RecordedRequest) => StubReply | undefined): FetchStub {
  http?.restore();
  http = stubFetch((req) =>
    req.url.startsWith("https://login.microsoftonline.com/")
      ? JSON.stringify({ access_token: "tok", expires_in: 3600 })
      : arm(req),
  );
  return http;
}

export const armCalls = (stub: FetchStub): RecordedRequest[] =>
  stub.calls.filter((c) => c.url.startsWith("https://management.azure.com/"));

/**
 * Call a tool with the service principal set (so no test ever runs the real az), and return its
 * text, or the message of the error it threw.
 */
export async function text(
  call: () => Promise<{ content: ReadonlyArray<{ text?: string }> }>,
): Promise<string> {
  try {
    const r = await withEnv(SP, call);
    return r.content.map((c) => c.text ?? "").join("");
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerAzureTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("azure_cost_list", () => {
  const REPLY = JSON.stringify({
    properties: {
      columns: [
        { name: "Cost", type: "Number" },
        { name: "UsageDate", type: "Number" },
        { name: "ServiceName", type: "String" },
        { name: "Currency", type: "String" },
      ],
      rows: [[4, 20261101, "Storage", "USD"]],
      nextLink: "https://management.azure.com/x?$skiptoken=p2",
    },
  });

  it("states the quota and that it never pages on its own", () => {
    const d = tools.get("azure_cost_list").description;
    expect(d).toContain("600 per hour");
    expect(d).toContain("nextCursor");
  });

  it("makes exactly one POST, with the window, and returns rows and the next cursor", async () => {
    const stub = azure(() => REPLY);
    const out = await text(() =>
      tools.call("azure_cost_list", {
        scope: SCOPE,
        sinceMs: SINCE,
        untilMs: UNTIL,
        groupBy: [{ type: "Dimension", name: "ServiceName" }],
      }),
    );
    const [call, ...rest] = armCalls(stub);
    expect(rest).toHaveLength(0);
    expect(call?.method).toBe("POST");
    expect(call?.url).toBe(
      `https://management.azure.com${SCOPE}/providers/Microsoft.CostManagement/query?api-version=2026-06-01`,
    );
    expect(call?.redirect).toBe("manual");
    expect(JSON.parse(call?.body ?? "{}")).toMatchObject({
      type: "ActualCost",
      timePeriod: { from: "2026-11-01T00:00:00Z", to: "2026-11-03T23:59:59Z" },
      dataset: { granularity: "Daily", grouping: [{ type: "Dimension", name: "ServiceName" }] },
    });
    expect(JSON.parse(out)).toEqual({
      items: [
        {
          date: "2026-11-01",
          amount: 4,
          currency: "USD",
          groups: [{ name: "ServiceName", value: "Storage" }],
        },
      ],
      nextCursor: "p2",
      skipped: 0,
    });
  });

  it("sends a cursor as one encoded $skiptoken, so it cannot add a parameter", async () => {
    const stub = azure(() => REPLY);
    await text(() =>
      tools.call("azure_cost_list", {
        scope: SCOPE,
        sinceMs: SINCE,
        untilMs: UNTIL,
        cursor: "x&api-version=1",
      }),
    );
    expect(armCalls(stub)[0]?.url).toEndWith(
      "?api-version=2026-06-01&$skiptoken=x%26api-version%3D1",
    );
  });

  it("refuses a window over 365 days, more than two groupings and a bad scope, before any request", async () => {
    const stub = azure(() => REPLY);
    const refused = async (args: Record<string, unknown>, says: string) => {
      const out = await text(() => tools.call("azure_cost_list", { scope: SCOPE, ...args }));
      expect(out).toContain(says);
    };
    await refused({ sinceMs: UNTIL - 366 * DAY_MS, untilMs: UNTIL }, "365 days");
    await refused(
      {
        groupBy: [
          { type: "Dimension", name: "A" },
          { type: "Dimension", name: "B" },
          { type: "TagKey", name: "c" },
        ],
      },
      "groupBy",
    );
    await refused({ scope: `${SCOPE}/../x` }, "scope");
    expect(armCalls(stub)).toHaveLength(0);
  });

  it("a 429 says how long to wait, or later; a 204 is an empty page", async () => {
    azure(() => ({
      status: 429,
      body: "{}",
      headers: { "x-ms-ratelimit-microsoft.costmanagement-qpu-retry-after": "12" },
    }));
    expect(await text(() => tools.call("azure_cost_list", { scope: SCOPE }))).toContain(
      "12 seconds",
    );
    azure(() => ({ status: 429, body: "{}" }));
    expect(await text(() => tools.call("azure_cost_list", { scope: SCOPE }))).toContain("later");
    azure(() => ({ status: 204, body: "" }));
    expect(JSON.parse(await text(() => tools.call("azure_cost_list", { scope: SCOPE })))).toEqual({
      items: [],
      nextCursor: null,
      skipped: 0,
    });
  });
});
