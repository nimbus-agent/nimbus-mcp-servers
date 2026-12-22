import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerCloudzeroToolsWith } from "../src/tools.ts";
import { API_KEY, BASE, pagination } from "./fixtures.ts";

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
});

let http: FetchStub | undefined;

afterEach(() => {
  http?.restore();
  http = undefined;
});

const DAY = 86_400_000;
/** 2026-12-22T10:00:00Z */
const NOW = Date.UTC(2026, 11, 22, 10);

let nowMs = NOW;
let tools: CapturedTools;

beforeEach(() => {
  tools = captureTools((server: never) => registerCloudzeroToolsWith(server, { now: () => nowMs }));
});

function costs(nextCursor: string | null = null) {
  return JSON.stringify({
    costs: [
      { usage_date: "2026-12-20T00:00:00+00:00", cost: 10, Region: "us-east-1" },
      { usage_date: "2026-12-21T00:00:00+00:00", cost: "bad", Region: "us-east-1" },
    ],
    pagination: pagination(nextCursor),
  });
}

function serve(body = costs()): FetchStub {
  http = stubFetch(body);
  return http;
}

function call(args: Record<string, unknown>) {
  return withEnv({ CLOUDZERO_API_KEY: API_KEY, CLOUDZERO_TEST_KEY: undefined }, () =>
    tools.callJson("cloudzero_cost_list", args),
  );
}

function params(stub: FetchStub): URLSearchParams {
  return new URL(stub.only.url).searchParams;
}

describe("cloudzero_cost_list", () => {
  afterEach(() => {
    nowMs = NOW;
  });

  it("asks for one daily page and maps it to cost rows, counting what it cannot read", async () => {
    const stub = serve();
    const answer = await call({ groupBy: ["Region"] });
    const url = new URL(stub.only.url);
    expect(url.origin + url.pathname).toBe(`${BASE}/v2/billing/costs`);
    expect(params(stub).get("granularity")).toBe("daily");
    expect(params(stub).get("cost_type")).toBe("real_cost");
    expect(answer).toEqual({
      items: [
        {
          date: "2026-12-20",
          amount: 10,
          currency: null,
          groups: [{ name: "Region", value: "us-east-1" }],
        },
      ],
      nextCursor: null,
      skipped: 1,
    });
  });

  it("defaults to the 7 days before the next UTC midnight, so calls minutes apart match", async () => {
    const first = serve();
    await call({});
    const a = params(first);
    http?.restore();
    nowMs = NOW + 10 * 60_000;
    const second = serve();
    await call({});
    const b = params(second);
    expect(a.get("end_date")).toBe("2026-12-23T00:00:00.000Z");
    expect(a.get("start_date")).toBe("2026-12-16T00:00:00.000Z");
    expect(b.get("start_date")).toBe(a.get("start_date"));
    expect(b.get("end_date")).toBe(a.get("end_date"));
  });

  it("sends the window it is given, the start moved back to UTC midnight", async () => {
    const stub = serve();
    await call({ sinceMs: NOW - 3 * DAY, untilMs: NOW });
    expect(params(stub).get("start_date")).toBe("2026-12-19T00:00:00.000Z");
    expect(params(stub).get("end_date")).toBe("2026-12-22T10:00:00.000Z");
  });

  it("encodes groups, filters and the cursor exactly once", async () => {
    const stub = serve();
    const filters = { "!Account": ["1"], "Tag:cost=center": ["a&b#c"] };
    await call({
      groupBy: ["Tag:Name", "Region"],
      filters,
      costType: "amortized_cost",
      cursor: "c+/=%1",
    });
    const p = params(stub);
    expect(p.getAll("group_by")).toEqual(["Tag:Name", "Region"]);
    expect(JSON.parse(p.get("filters") ?? "")).toEqual(filters);
    expect(p.get("cost_type")).toBe("amortized_cost");
    expect(p.get("cursor")).toBe("c+/=%1");
    expect(p.get("start_date")).not.toBeNull();
  });

  it("sends no filters when none are given", async () => {
    const stub = serve();
    await call({});
    expect(params(stub).has("filters")).toBe(false);
  });

  it("makes one request per call, even when there is a next page", async () => {
    const stub = serve(costs("next+1"));
    const answer = await call({});
    expect(stub.calls).toHaveLength(1);
    expect(answer).toMatchObject({ nextCursor: "next+1" });
  });

  it("refuses a reversed or over-long window before any request", async () => {
    const stub = serve();
    await expect(call({ sinceMs: NOW, untilMs: NOW - DAY })).rejects.toThrow(
      "untilMs must be after sinceMs",
    );
    await expect(call({ sinceMs: NOW - 367 * DAY, untilMs: NOW })).rejects.toThrow(
      "the window may not exceed 366 days",
    );
    expect(stub.calls).toHaveLength(0);
  });

  it("refuses a negated group, a control character in a filter, and a hostile dimension", async () => {
    const stub = serve();
    await expect(call({ groupBy: ["!Region"] })).rejects.toThrow(/"groupBy"/);
    await expect(call({ filters: { Region: ["a\nb"] } })).rejects.toThrow(
      "a filter value with no control characters",
    );
    await expect(call({ groupBy: ["Region&x=1"] })).rejects.toThrow(/"groupBy"/);
    await expect(call({ filters: { "Re gion\n": ["a"] } })).rejects.toThrow(/"filters"/);
    expect(stub.calls).toHaveLength(0);
  });

  it("is an error naming the endpoint, quoting nothing, when the reply has no costs", async () => {
    serve(JSON.stringify({ rows: [{ secret: "quoted-secret" }] }));
    const err = await call({}).catch((e: unknown) => e);
    expect(String(err)).toContain("/v2/billing/costs");
    expect(String(err)).not.toContain("quoted-secret");
  });
});
