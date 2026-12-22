import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  captureStandaloneTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerDatadogTools } from "../src/tools.ts";
import {
  BUDGET,
  bodyOf,
  budgetWith,
  configured,
  toolsAt,
  trace,
  USER_EMAIL,
  USER_ID,
} from "./fixtures.ts";

const WRITES = ["datadog_budget_create", "datadog_budget_update", "datadog_budget_delete"];
const register = (server: never) => registerDatadogTools(server);
const SCOPE_ENV = "NIMBUS_MCP_DATADOG_WRITE_SCOPE";
const VALIDATE = "POST /api/v2/cost/budget/validate";
const PUT = "PUT /api/v2/cost/budget";
const READ = "GET /api/v2/cost/budget/b_1";

const VALID = JSON.stringify({ data: { attributes: { valid: true, errors: [] } } });
const wrap = (data: unknown) => JSON.stringify({ data });
const service = (tag_value: string) => [{ tag_key: "service", tag_value }];

const CREATE = {
  name: "Compute",
  metric: "aws.cost.amortized",
  filters: { env: ["prod"] },
  groupBy: ["service"],
  entries: [
    { month: "2027-02", amount: 200, tags: { service: "ec2" } },
    { month: "2027-01", amount: 100, tags: { service: "ec2" } },
  ],
};

let http: FetchStub | undefined;

interface Replies {
  readonly read?: StubReply;
  readonly forecast?: StubReply;
  readonly validate?: StubReply;
  readonly write?: StubReply;
}

function serve({
  read = wrap(BUDGET),
  forecast = { status: 404, body: "{}" },
  validate = VALID,
  write = wrap(BUDGET),
}: Replies = {}) {
  http?.restore();
  http = stubFetch((req: RecordedRequest) => {
    if (req.url.endsWith("/custom-forecast")) return forecast;
    if (req.method === "GET") return read;
    return req.url.endsWith("/validate") ? validate : write;
  });
  return http;
}

const call = (tool: string, args: Record<string, unknown>) =>
  configured(() => toolsAt().callJson(tool, args));

const standalone = (scope: string, tool: string, args: Record<string, unknown>) =>
  configured(() => approvedStandaloneWrite(register, { [SCOPE_ENV]: scope }, tool, args));

/** The attributes of the PUT the stub saw. */
function putAttributes(stub: FetchStub): Record<string, unknown> {
  const body = bodyOf(stub.calls.find((c) => c.method === "PUT"));
  return (body as { data: { attributes: Record<string, unknown> } }).data.attributes;
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("datadog_budget_create", () => {
  it("validates the budget, then sends the same one", async () => {
    const stub = serve();
    const answer = await call("datadog_budget_create", CREATE);
    expect(answer).toMatchObject({ ok: true, budget: { id: "b_1" } });
    expect(trace(stub)).toEqual([VALIDATE, PUT]);
    const expected = {
      data: {
        type: "budget",
        attributes: {
          name: "Compute",
          metrics_query: 'aws.cost.amortized{(env:"prod")} by {service}',
          start_month: 202701,
          end_month: 202702,
          total_amount: 300,
          entries: [
            { month: 202702, amount: 200, tag_filters: service("ec2") },
            { month: 202701, amount: 100, tag_filters: service("ec2") },
          ],
        },
      },
    };
    expect(bodyOf(stub.calls[0])).toEqual(expected);
    expect(bodyOf(stub.calls[1])).toEqual(expected);
  });

  it("sends no tag filters for a budget that is not grouped", async () => {
    const stub = serve();
    await call("datadog_budget_create", {
      name: "All",
      metric: "all.cost",
      entries: [{ month: "2027-01", amount: 1 }],
    });
    expect(putAttributes(stub)).toMatchObject({
      metrics_query: "all.cost{*}",
      entries: [{ month: 202701, amount: 1 }],
    });
  });

  it.each([
    [
      "says why Datadog refused it",
      JSON.stringify({ data: { attributes: { valid: false, errors: ["missing month"] } } }),
      "Datadog refused the budget: missing month",
    ],
    ["needs a clear yes", "{}", "Datadog did not confirm the budget is valid"],
  ])("writes nothing after a failed validation: %s", async (_name, validate, message) => {
    const stub = serve({ validate });
    await expect(call("datadog_budget_create", CREATE)).rejects.toThrow(message);
    expect(trace(stub)).toEqual([VALIDATE]);
  });

  it("takes whole amounts only: the consent request cannot carry a fraction", async () => {
    const stub = serve();
    await expect(
      call("datadog_budget_create", {
        name: "All",
        metric: "all.cost",
        entries: [{ month: "2027-01", amount: 1.5 }],
      }),
    ).rejects.toThrow("a whole amount");
    expect(stub.calls).toHaveLength(0);
  });

  it("does not report a budget the reply does not name", async () => {
    serve({ write: "{}" });
    await expect(call("datadog_budget_create", CREATE)).rejects.toThrow(
      "Datadog's reply did not confirm the budget; the change was sent, read it back before retrying",
    );
  });

  it.each([
    [
      "a month and tag set given twice",
      {
        entries: [
          { month: "2027-01", amount: 1, tags: { service: "a" } },
          { month: "2027-01", amount: 2, tags: { service: "a" } },
        ],
      },
      "entries names 2027-01 twice with the same tags",
    ],
    [
      "a missing tag",
      { entries: [{ month: "2027-01", amount: 1 }] },
      "each entry's tags must have exactly the groupBy keys: service",
    ],
    [
      "a tag that is not grouped by",
      { entries: [{ month: "2027-01", amount: 1, tags: { service: "a", env: "b" } }] },
      "each entry's tags must have exactly the groupBy keys: service",
    ],
    [
      "tags without a grouping",
      { groupBy: [], entries: [{ month: "2027-01", amount: 1, tags: { service: "a" } }] },
      "each entry's tags must have exactly the groupBy keys: none",
    ],
  ])("refuses %s in both modes, asking Datadog nothing", async (_name, change, message) => {
    const stub = serve();
    const args = { ...CREATE, ...change };
    await expect(call("datadog_budget_create", args)).rejects.toThrow(message);
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    const run = await standalone("site:datadoghq.com", "datadog_budget_create", args);
    expect(run.answer).toEqual({ ok: false, error: message });
    expect(stub.calls).toHaveLength(0);
  });
});

describe("datadog_budget_update", () => {
  it("sends every stored entry with the changes laid over, and nothing it only read", async () => {
    const withCosts = budgetWith({
      tags: ["service"],
      costs: { actual: 1 },
      entries: BUDGET.attributes.entries.map((e) => ({ ...e, costs: { actual: 1 } })),
    });
    const stub = serve({ read: wrap(withCosts) });
    await call("datadog_budget_update", {
      budgetId: "b_1",
      entries: [
        { month: "2026-12", amount: 550, tags: { service: "ec2" } },
        { month: "2027-03", amount: 50, tags: { service: "s3" } },
      ],
    });
    expect(trace(stub)).toEqual([READ, VALIDATE, PUT]);
    const attributes = {
      name: "my budget",
      metrics_query: "aws.cost.amortized{service:ec2} by {service}",
      start_month: 202612,
      end_month: 202703,
      total_amount: 1100,
      entries: [
        { month: 202612, amount: 550, tag_filters: service("ec2") },
        { month: 202612, amount: 200, tag_filters: service("s3") },
        { month: 202701, amount: 300, tag_filters: service("ec2") },
        { month: 202703, amount: 50, tag_filters: service("s3") },
      ],
    };
    expect(bodyOf(stub.calls[1])).toEqual({ data: { type: "budget", id: "b_1", attributes } });
    expect(bodyOf(stub.calls[2])).toEqual({
      data: { type: "budget", id: "b_1", attributes: { ...attributes, tags: ["service"] } },
    });
  });

  it("sends a stored amount with a fraction back as it was", async () => {
    const entries = [{ month: 202612, amount: 10.25, tag_filters: service("ec2") }];
    const stub = serve({ read: wrap(budgetWith({ entries })) });
    await call("datadog_budget_update", { budgetId: "b_1", name: "Renamed" });
    expect(putAttributes(stub)).toMatchObject({ entries, total_amount: 10.25 });
  });

  it("keeps both changes when two updates of one budget run at once", async () => {
    let stored: unknown = BUDGET;
    http = stubFetch((req: RecordedRequest) => {
      if (req.url.endsWith("/validate")) return VALID;
      if (req.method === "PUT") stored = (bodyOf(req) as { data: unknown }).data;
      return wrap(stored);
    });
    await configured(async () => {
      const tools = toolsAt();
      const set = (month: string, amount: number) =>
        tools.callJson("datadog_budget_update", {
          budgetId: "b_1",
          entries: [{ month, amount, tags: { service: "ec2" } }],
        });
      await Promise.all([set("2026-12", 501), set("2027-01", 301)]);
    });
    expect(stored).toMatchObject({
      attributes: { entries: [{ amount: 501 }, { amount: 200 }, { amount: 301 }] },
    });
  });

  it("is not held up by an earlier update that failed", async () => {
    http = stubFetch((req: RecordedRequest) => {
      if (req.url.endsWith("/validate")) {
        return JSON.stringify(bodyOf(req)).includes("Bad") ? "{}" : VALID;
      }
      return wrap(BUDGET);
    });
    const [bad, good] = await configured(() => {
      const tools = toolsAt();
      const rename = (name: string) =>
        tools.callJson("datadog_budget_update", { budgetId: "b_1", name });
      return Promise.allSettled([rename("Bad"), rename("Good")]);
    });
    expect([bad.status, good.status]).toEqual(["rejected", "fulfilled"]);
  });

  it("renames a budget without losing an entry or a month", async () => {
    const stub = serve({ read: wrap(budgetWith({ start_month: 202611 })) });
    await call("datadog_budget_update", { budgetId: "b_1", name: "Renamed" });
    expect(putAttributes(stub)).toMatchObject({
      name: "Renamed",
      start_month: 202611,
      end_month: 202701,
      entries: BUDGET.attributes.entries,
    });
  });

  it("matches tags whatever their order", async () => {
    const pair = [
      { tag_key: "team", tag_value: "a" },
      { tag_key: "env", tag_value: "b" },
    ];
    const stub = serve({
      read: wrap(budgetWith({ entries: [{ month: 202612, amount: 1, tag_filters: pair }] })),
    });
    await call("datadog_budget_update", {
      budgetId: "b_1",
      entries: [{ month: "2026-12", amount: 9, tags: { env: "b", team: "a" } }],
    });
    expect(putAttributes(stub)["entries"]).toEqual([
      { month: 202612, amount: 9, tag_filters: pair },
    ]);
  });

  it("only reads for an unknown id, so nothing is created", async () => {
    const stub = serve({ read: { status: 404, body: "{}" } });
    await expect(
      call("datadog_budget_update", { budgetId: "b_1", name: "Renamed" }),
    ).rejects.toThrow("no Datadog budget b_1");
    expect(trace(stub)).toEqual([READ]);
  });

  it.each([
    ["another id", { ...BUDGET, id: "b_2" }],
    ["no entries", budgetWith({ entries: undefined })],
    ["an empty entry list", budgetWith({ entries: [] })],
    ["an unreadable amount", budgetWith({ entries: [{ month: 202612, amount: "5" }] })],
    ["an unreadable month", budgetWith({ entries: [{ month: 202613, amount: 5 }] })],
    [
      "unreadable tags",
      budgetWith({ entries: [{ month: 202612, amount: 5, tag_filters: [{ tag_key: "a" }] }] }),
    ],
    [
      "two entries alike",
      budgetWith({
        entries: [
          { month: 202612, amount: 5 },
          { month: 202612, amount: 6 },
        ],
      }),
    ],
    ["no query", budgetWith({ metrics_query: undefined })],
    ["an unreadable end", budgetWith({ end_month: "soon" })],
  ])("refuses to write back a stored budget with %s", async (_name, stored) => {
    const stub = serve({ read: wrap(stored) });
    await expect(
      call("datadog_budget_update", { budgetId: "b_1", name: "Renamed" }),
    ).rejects.toThrow("cannot be updated here");
    expect(trace(stub)).toEqual([READ]);
  });

  it("refuses an entry whose tag keys the budget does not use", async () => {
    const stub = serve();
    await expect(
      call("datadog_budget_update", {
        budgetId: "b_1",
        entries: [{ month: "2027-01", amount: 1, tags: { team: "a" } }],
      }),
    ).rejects.toThrow("each entry's tags must have exactly the budget's keys: service");
    expect(trace(stub)).toEqual([READ]);
  });

  it("does not report a reply that names another budget", async () => {
    serve({ write: wrap({ ...BUDGET, id: "b_new" }) });
    await expect(
      call("datadog_budget_update", { budgetId: "b_1", name: "Renamed" }),
    ).rejects.toThrow("Datadog's reply did not confirm the budget");
  });

  it("refuses when nothing is given", async () => {
    const stub = serve();
    await expect(call("datadog_budget_update", { budgetId: "b_1" })).rejects.toThrow(
      "give at least one of name or entries",
    );
    expect(stub.calls).toHaveLength(0);
  });
});

describe("datadog_budget_delete", () => {
  it("reads the budget, then deletes it", async () => {
    const stub = serve({ write: { status: 200, body: "" } });
    expect(await call("datadog_budget_delete", { budgetId: "b_1" })).toEqual({
      ok: true,
      budgetId: "b_1",
    });
    expect(trace(stub)).toEqual([READ, "DELETE /api/v2/cost/budget/b_1"]);
  });

  it("deletes nothing for an unknown id", async () => {
    const stub = serve({ read: { status: 404, body: "{}" } });
    await expect(call("datadog_budget_delete", { budgetId: "b_1" })).rejects.toThrow(
      "no Datadog budget b_1",
    );
    expect(trace(stub)).toEqual([READ]);
  });
});

describe("standalone", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  it("lists the writes only to a client that can be asked", () => {
    const names = (elicitation: boolean) =>
      captureStandaloneTools(register, { elicitation }).tools.names();
    expect(names(false).some((n) => WRITES.includes(n))).toBe(false);
    expect(WRITES.every((n) => names(true).includes(n))).toBe(true);
  });

  it("creates only on a site in scope", async () => {
    const stub = serve();
    const run = await standalone("site:datadoghq.com", "datadog_budget_create", CREATE);
    expect(run.answer).toMatchObject({ ok: true });
    const sent = stub.calls.length;
    const out = await standalone("site:datadoghq.eu", "datadog_budget_create", CREATE);
    expect(out.answer).toEqual({
      ok: false,
      error: `out of scope: site:datadoghq.com is not in ${SCOPE_ENV}`,
    });
    expect(stub.calls).toHaveLength(sent);
  });

  it.each([
    ["datadog_budget_update", { budgetId: "b_2", name: "Renamed" }],
    ["datadog_budget_delete", { budgetId: "b_2" }],
  ])("keeps %s to the budgets in scope", async (tool, args) => {
    const stub = serve();
    const out = await standalone("budget:b_1", tool, args);
    expect(out.answer).toEqual({
      ok: false,
      error: `out of scope: budget:b_2 is not in ${SCOPE_ENV}`,
    });
    expect(stub.calls).toHaveLength(0);
  });

  const FORECAST = [{ month: 202612, amount: 400, tag_filters: service("ec2") }];
  it.each<[string, StubReply, unknown]>([
    [
      "the entries it had",
      wrap({ attributes: { created_by: USER_ID, updated_by: USER_EMAIL, entries: FORECAST } }),
      FORECAST,
    ],
    ["that there was none", { status: 404, body: "{}" }, null],
    [
      "that it could not be read",
      { status: 500, body: "oops" },
      { captureFailed: expect.stringContaining("500") },
    ],
  ])("records the custom forecast a delete takes with it: %s", async (_name, forecast, kept) => {
    const stub = serve({ forecast });
    const run = await standalone("budget:b_1", "datadog_budget_delete", { budgetId: "b_1" });
    expect(run.answer).toMatchObject({ ok: true });
    expect(trace(stub)).toContain(`${READ}/custom-forecast`);
    const preState = run.audit.find((e) => e.outcome === "executed")?.detail["preState"];
    expect(preState).toMatchObject({ id: "b_1", customForecast: kept });
    expect(JSON.stringify(preState)).not.toContain(USER_ID);
    expect(JSON.stringify(preState)).not.toContain(USER_EMAIL);
  });

  it.each([
    ["datadog_budget_update", { budgetId: "b_1", name: "Renamed" }],
    ["datadog_budget_delete", { budgetId: "b_1" }],
  ])("records the budget before %s", async (tool, args) => {
    serve();
    const run = await standalone("budget:b_1", tool, args);
    expect(run.answer).toMatchObject({ ok: true });
    const executed = run.audit.find((e) => e.outcome === "executed");
    expect(executed?.detail["preState"]).toMatchObject({
      id: "b_1",
      name: "my budget",
      entries: BUDGET.attributes.entries,
    });
    expect(executed?.detail["preState"]).not.toHaveProperty("created_by");
  });
});
