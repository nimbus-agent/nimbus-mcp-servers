import { describe, expect, it } from "bun:test";
import { setConnectorMode } from "../../../shared/connector-mode.ts";
import { armCalls, azure, SCOPE, text, useAzureTools } from "./azure-harness.ts";

const DAY_MS = 86_400_000;
const SINCE = Date.UTC(2026, 10, 1);
const UNTIL = Date.UTC(2026, 10, 3);
const t = useAzureTools(() => setConnectorMode("gateway"));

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

  it("ends the window as the cost kit does: a midnight untilMs excludes its day, any later time includes it", async () => {
    const body = async (untilMs: number) => {
      const stub = azure(() => REPLY);
      await text(() =>
        t.tools().call("azure_cost_list", { scope: SCOPE, sinceMs: SINCE, untilMs }),
      );
      return JSON.parse(armCalls(stub)[0]?.body ?? "{}").timePeriod;
    };
    expect(await body(Date.UTC(2026, 11, 1))).toEqual({
      from: "2026-11-01T00:00:00Z",
      to: "2026-11-30T23:59:59Z",
    });
    expect((await body(Date.UTC(2026, 11, 1, 12))).to).toBe("2026-12-01T23:59:59Z");
  });

  it("states the quota and that it never pages on its own", () => {
    const d = t.tools().get("azure_cost_list").description;
    expect(d).toContain("600 per hour");
    expect(d).toContain("nextCursor");
  });

  it("makes exactly one POST, with the window, and returns rows and the next cursor", async () => {
    const stub = azure(() => REPLY);
    const out = await text(() =>
      t.tools().call("azure_cost_list", {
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
      timePeriod: { from: "2026-11-01T00:00:00Z", to: "2026-11-02T23:59:59Z" },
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
      t.tools().call("azure_cost_list", {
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
      const out = await text(() => t.tools().call("azure_cost_list", { scope: SCOPE, ...args }));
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
    expect(await text(() => t.tools().call("azure_cost_list", { scope: SCOPE }))).toContain(
      "12 seconds",
    );
    azure(() => ({ status: 429, body: "{}" }));
    expect(await text(() => t.tools().call("azure_cost_list", { scope: SCOPE }))).toContain(
      "later",
    );
    azure(() => ({ status: 204, body: "" }));
    expect(
      JSON.parse(await text(() => t.tools().call("azure_cost_list", { scope: SCOPE }))),
    ).toEqual({
      items: [],
      nextCursor: null,
      skipped: 0,
    });
  });
});

describe("a cost query that times out", () => {
  it("is a read: it does not say anything may have been applied", async () => {
    azure(() => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    const said = await text(() =>
      t
        .tools()
        .call("azure_cost_list", { scope: SCOPE, sinceMs: SINCE, untilMs: SINCE + 86_400_000 }),
    );
    expect(said).toBe("The operation timed out.");
  });
});
