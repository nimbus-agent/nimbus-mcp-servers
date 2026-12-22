import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  captureStandaloneTools,
  type FetchStub,
  stubFetch,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerCloudhealthTools } from "../src/tools.ts";
import {
  BUDGET_ID,
  calls,
  configured,
  type GraphqlRequest,
  graphqlOf,
  isLogin,
  LOGIN,
  MONTHS_2026,
  RAW_BUDGET,
  stubGraphql,
  toolsAt,
} from "./fixtures.ts";

const WRITES = [
  "cloudhealth_budget_create",
  "cloudhealth_budget_update",
  "cloudhealth_budget_delete",
  "cloudhealth_cost_anomaly_feedback_update",
];
const SCOPE_ENV = "NIMBUS_MCP_CLOUDHEALTH_WRITE_SCOPE";
const OTHER_ID = BUDGET_ID.replace("5b3f", "5b3e");

const TOTAL = {
  ...RAW_BUDGET,
  type: "TOTAL",
  data: MONTHS_2026.map((period) => ({ period, amount: 10.25 })),
};
const year = (amount: number, extra: Record<string, string> = {}) =>
  MONTHS_2026.map((month) => ({ month, amount, ...extra }));
const CREATE = { name: "Platform", cloud: "AWS", fiscalStart: "2026-01", entries: year(100) };

let http: FetchStub | undefined;

interface Replies {
  readonly read?: unknown;
  readonly created?: unknown;
  readonly updated?: unknown;
  readonly deleted?: unknown;
}

function serve({
  read = RAW_BUDGET,
  created = RAW_BUDGET,
  updated,
  deleted = true,
}: Replies = {}): FetchStub {
  http?.restore();
  const stub = stubGraphql(({ query }: GraphqlRequest) => {
    if (query.includes("createBudget")) return { createBudget: created };
    if (query.includes("updateBudget")) {
      // By default CloudHealth answers with the budget as the update leaves it.
      const after = { ...(read as Record<string, unknown>), ...inputOf(stub) };
      return { updateBudget: updated ?? after };
    }
    if (query.includes("delete(")) return { delete: deleted };
    return { node: read };
  });
  http = stub;
  return stub;
}

/** The kind of each request but the logins. */
const trace = (stub: FetchStub) =>
  calls(stub).map((c) => /createBudget|updateBudget|delete\(|node\(/.exec(graphqlOf(c).query)?.[0]);

/** The document of the last request. */
const lastDocument = (stub: FetchStub) => graphqlOf(calls(stub).at(-1)).query;

/** The `input` literal of the last request, read back as GraphQL reads it. */
function inputOf(stub: FetchStub): Record<string, unknown> {
  const text = /input: (\{.*\})\) \{ id/s.exec(lastDocument(stub))?.[1] ?? "null";
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[^"]+/g) ?? [];
  const json = tokens
    .map((t) =>
      t.startsWith('"')
        ? t
        : t.replace(/([A-Za-z_]\w*)(\s*:)?/g, (word: string, name: string, colon?: string) =>
            colon !== undefined || !/^(true|false|null)$/.test(name)
              ? `"${name}"${colon ?? ""}`
              : word,
          ),
    )
    .join("");
  return JSON.parse(json) as Record<string, unknown>;
}

const call = (tool: string, args: Record<string, unknown>) =>
  configured(() => toolsAt().callJson(tool, args));

const standalone = (scope: string, tool: string, args: Record<string, unknown>) =>
  configured(() =>
    approvedStandaloneWrite(
      (server: never) => registerCloudhealthTools(server),
      { [SCOPE_ENV]: scope },
      tool,
      args,
    ),
  );

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("cloudhealth_budget_create", () => {
  it("creates an overall budget for the fiscal year", async () => {
    const stub = serve();
    expect(await call("cloudhealth_budget_create", CREATE)).toMatchObject({
      ok: true,
      budget: { id: BUDGET_ID },
    });
    expect(trace(stub)).toEqual(["createBudget"]);
    expect(lastDocument(stub)).toContain("cloud: AWS,");
    expect(lastDocument(stub)).toContain("type: TOTAL,");
    expect(lastDocument(stub)).not.toContain("createdBy");
    expect(inputOf(stub)).toEqual({
      cloud: "AWS",
      name: "Platform",
      useAmortization: false,
      isActive: true,
      fiscalStart: "2026-01",
      fiscalEnd: "2026-12",
      type: "TOTAL",
      useRollover: false,
      data: MONTHS_2026.map((period) => ({ period, amount: 100 })),
    });
  });

  it("creates one split by a perspective, over the turn of a year", async () => {
    const stub = serve();
    const group = { perspectiveId: "p1", perspectiveGroupId: "web" };
    const months = [
      ...MONTHS_2026.slice(6),
      ...MONTHS_2026.slice(0, 6).map((m) => m.replace("2026", "2027")),
    ];
    await call("cloudhealth_budget_create", {
      ...CREATE,
      fiscalStart: "2026-07",
      useAmortization: true,
      entries: months.map((month) => ({ month, amount: 1, ...group })),
    });
    expect(inputOf(stub)).toMatchObject({
      type: "CATEGORIZED",
      fiscalEnd: "2027-06",
      useAmortization: true,
      data: months.map((period) => ({ period, amount: 1, ...group })),
    });
  });

  it("sends a name that looks like GraphQL as a name", async () => {
    const stub = serve();
    const name = 'x", isActive: false, name: "y\\';
    await call("cloudhealth_budget_create", { ...CREATE, name });
    expect(inputOf(stub)).toMatchObject({ name, isActive: true });
  });

  it("does not report a budget the reply does not name", async () => {
    for (const created of [null, {}, { ...RAW_BUDGET, id: "crn:1:perspective/x" }]) {
      serve({ created });
      await expect(call("cloudhealth_budget_create", CREATE)).rejects.toThrow(
        "CloudHealth's reply did not confirm the budget; the change was sent, read it back before retrying",
      );
    }
  });

  it("does not take a reply with errors for a success", async () => {
    http = stubFetch((req) =>
      isLogin(req)
        ? LOGIN
        : JSON.stringify({ data: { createBudget: RAW_BUDGET }, errors: [{ message: "taken" }] }),
    );
    await expect(call("cloudhealth_budget_create", CREATE)).rejects.toThrow("CloudHealth: taken");
  });

  it("takes whole amounts only: the consent request cannot carry a fraction", async () => {
    const stub = serve();
    await expect(
      call("cloudhealth_budget_create", { ...CREATE, entries: year(1.5) }),
    ).rejects.toThrow("a whole amount");
    expect(stub.calls).toHaveLength(0);
  });

  const web = { perspectiveId: "p1", perspectiveGroupId: "web" };
  it.each<[string, unknown[], string]>([
    [
      "half a group",
      year(1, { perspectiveId: "p1" }),
      "an entry needs both perspectiveId and perspectiveGroupId, or neither",
    ],
    [
      "entries with and without a group",
      [...year(1), ...year(1, web)],
      "give every entry a perspective group, or none",
    ],
    [
      "two perspectives",
      [...year(1, web), ...year(1, { ...web, perspectiveId: "p2" })],
      "a budget is split by one perspective",
    ],
    [
      "a month outside the year",
      [...year(1), { month: "2027-01", amount: 1 }],
      "2027-01 is outside the budget's year, 2026-01 to 2026-12",
    ],
    [
      "a month given twice",
      [...year(1), { month: "2026-03", amount: 2 }],
      "entries names 2026-03 twice for the same group",
    ],
    [
      "a missing month",
      year(1).slice(1),
      "give all 12 months for each group: CloudHealth may fill in the missing ones itself",
    ],
  ])("refuses %s in both modes, asking CloudHealth nothing", async (_name, entries, message) => {
    const stub = serve();
    const args = { ...CREATE, entries };
    await expect(call("cloudhealth_budget_create", args)).rejects.toThrow(message);
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    const run = await standalone("cloud:AWS", "cloudhealth_budget_create", args);
    expect(run.answer).toEqual({ ok: false, error: message });
    expect(stub.calls).toHaveLength(0);
  });
});

describe("cloudhealth_budget_update", () => {
  const web = { perspectiveId: "p1", perspectiveGroupId: "web" };

  it("sends every stored entry with the changes laid over", async () => {
    const stub = serve();
    await call("cloudhealth_budget_update", {
      budgetId: BUDGET_ID,
      entries: [
        { month: "2026-03", amount: 7, ...web },
        ...year(8, { perspectiveId: "p1", perspectiveGroupId: "new" }),
      ],
    });
    expect(trace(stub)).toEqual(["node(", "updateBudget"]);
    expect(graphqlOf(calls(stub)[1]).variables).toEqual({ id: BUDGET_ID });
    expect(inputOf(stub)).toEqual({
      data: [
        ...RAW_BUDGET.data.map((e) =>
          e.period === "2026-03" && e.perspectiveGroupId === "web" ? { ...e, amount: 7 } : e,
        ),
        ...MONTHS_2026.map((period) => ({
          period,
          amount: 8,
          perspectiveId: "p1",
          perspectiveGroupId: "new",
        })),
      ],
    });
  });

  it("sends a stored amount with a fraction back as it was", async () => {
    const stub = serve({ read: TOTAL });
    await call("cloudhealth_budget_update", {
      budgetId: BUDGET_ID,
      entries: [{ month: "2026-01", amount: 5 }],
    });
    expect(inputOf(stub)["data"]).toEqual([
      { period: "2026-01", amount: 5 },
      ...TOTAL.data.slice(1),
    ]);
  });

  it("sends a rename or a flag alone, and touches no amount", async () => {
    const stub = serve({ read: { ...RAW_BUDGET, data: null } });
    await call("cloudhealth_budget_update", { budgetId: BUDGET_ID, name: "New" });
    expect(inputOf(stub)).toEqual({ name: "New" });
    await call("cloudhealth_budget_update", {
      budgetId: BUDGET_ID,
      useAmortization: false,
      useRollover: true,
    });
    expect(inputOf(stub)).toEqual({ useAmortization: false, useRollover: true });
  });

  it("keeps both changes when two updates of one budget run at once", async () => {
    let stored: Record<string, unknown> = TOTAL;
    const stub = stubGraphql(({ query }) => {
      if (!query.includes("updateBudget")) return { node: stored };
      stored = { ...stored, data: inputOf(stub)["data"] };
      return { updateBudget: stored };
    });
    http = stub;
    await configured(async () => {
      const tools = toolsAt();
      const set = (month: string, amount: number) =>
        tools.callJson("cloudhealth_budget_update", {
          budgetId: BUDGET_ID,
          entries: [{ month, amount }],
        });
      await Promise.all([set("2026-01", 1), set("2026-02", 2)]);
    });
    expect((stored["data"] as { amount: number }[]).slice(0, 3).map((e) => e.amount)).toEqual([
      1, 2, 10.25,
    ]);
  });

  const entry = { period: "2026-01", amount: 5 };
  it.each<[string, Record<string, unknown>]>([
    ["no entries", { data: [] }],
    ["an unreadable list", { data: null }],
    ["an unreadable amount", { data: [{ ...entry, amount: "5" }] }],
    ["an unreadable month", { data: [{ ...entry, period: "January" }] }],
    ["half a group", { data: [{ ...entry, perspectiveId: "p1" }] }],
    [
      "group ids that are not text",
      { data: [{ ...entry, perspectiveId: 1, perspectiveGroupId: 2 }] },
    ],
    ["two entries alike", { data: [entry, entry] }],
    ["entries of both kinds", { data: [entry, { ...entry, ...web }] }],
    ["an unreadable year", { data: [entry], fiscalEnd: "soon" }],
  ])("refuses to write back a stored budget with %s", async (_name, change) => {
    const stub = serve({ read: { ...RAW_BUDGET, ...change } });
    await expect(
      call("cloudhealth_budget_update", {
        budgetId: BUDGET_ID,
        entries: [{ month: "2026-01", amount: 1 }],
      }),
    ).rejects.toThrow("cannot be updated here");
    expect(trace(stub)).toEqual(["node("]);
  });

  it.each<[string, Record<string, unknown>, unknown, string]>([
    ["no group in a split budget", {}, RAW_BUDGET, "each entry needs a group of perspective p1"],
    [
      "another perspective",
      { ...web, perspectiveId: "p2" },
      RAW_BUDGET,
      "each entry needs a group of perspective p1",
    ],
    [
      "a new group without all 12 months",
      { ...web, perspectiveGroupId: "wbe" },
      RAW_BUDGET,
      "the budget has no entries for group wbe: give all 12 months to add it",
    ],
    ["a group in an overall budget", web, TOTAL, "takes no perspective group"],
    [
      "a month outside the year",
      { ...web, month: "2027-01" },
      RAW_BUDGET,
      "outside the budget's year",
    ],
  ])("refuses %s after reading the budget", async (_name, change, read, message) => {
    const stub = serve({ read });
    await expect(
      call("cloudhealth_budget_update", {
        budgetId: BUDGET_ID,
        entries: [{ month: "2026-01", amount: 1, ...change }],
      }),
    ).rejects.toThrow(message);
    expect(trace(stub)).toEqual(["node("]);
  });

  it("refuses a budget too large for one CloudHealth request", async () => {
    const data = Array.from({ length: 76 }, (_, g) =>
      MONTHS_2026.map((period) => ({
        period,
        amount: 1,
        perspectiveId: "p1",
        perspectiveGroupId: `g${String(g)}`,
      })),
    ).flat();
    const stub = serve({ read: { ...RAW_BUDGET, data } });
    await expect(
      call("cloudhealth_budget_update", {
        budgetId: BUDGET_ID,
        entries: [{ month: "2026-01", amount: 2, perspectiveId: "p1", perspectiveGroupId: "g0" }],
      }),
    ).rejects.toThrow("has more than 900 entries");
    expect(trace(stub)).toEqual(["node("]);
  });

  it.each<[string, Record<string, unknown>]>([
    ["name", { name: "New" }],
    ["flag", { useRollover: true }],
    ["amount", { entries: [{ month: "2026-01", amount: 7, ...web }] }],
  ])("does not report a change of %s the reply does not show", async (_name, change) => {
    serve({ updated: RAW_BUDGET });
    await expect(
      call("cloudhealth_budget_update", { budgetId: BUDGET_ID, ...change }),
    ).rejects.toThrow("CloudHealth's reply did not confirm the budget");
  });

  it("refuses an unknown id, an empty change and a reply for another budget", async () => {
    let stub = serve({ read: null });
    const rename = { budgetId: BUDGET_ID, name: "New" };
    await expect(call("cloudhealth_budget_update", rename)).rejects.toThrow(
      `no CloudHealth budget ${BUDGET_ID}`,
    );
    expect(trace(stub)).toEqual(["node("]);
    stub = serve();
    await expect(call("cloudhealth_budget_update", { budgetId: BUDGET_ID })).rejects.toThrow(
      "give at least one of name, useAmortization, useRollover or entries",
    );
    expect(stub.calls).toHaveLength(0);
    serve({ updated: { ...RAW_BUDGET, id: OTHER_ID } });
    await expect(call("cloudhealth_budget_update", rename)).rejects.toThrow(
      "CloudHealth's reply did not confirm the budget",
    );
  });
});

describe("cloudhealth_budget_delete", () => {
  const remove = (budgetId = BUDGET_ID) => call("cloudhealth_budget_delete", { budgetId });

  it("reads the budget, then deletes it", async () => {
    const stub = serve();
    expect(await remove()).toEqual({ ok: true, budgetId: BUDGET_ID });
    expect(trace(stub)).toEqual(["node(", "delete("]);
    expect(graphqlOf(calls(stub)[1]).variables).toEqual({ id: BUDGET_ID });
  });

  it.each<[string, unknown]>([
    ["nothing", null],
    ["another kind of object", { ...RAW_BUDGET, __typename: "Perspective" }],
    ["another budget", { ...RAW_BUDGET, id: OTHER_ID }],
  ])("deletes nothing when the id names %s", async (_name, read) => {
    const stub = serve({ read });
    await expect(remove()).rejects.toThrow(`no CloudHealth budget ${BUDGET_ID}`);
    expect(trace(stub)).toEqual(["node("]);
  });

  it("refuses the id of any other object before any request", async () => {
    const stub = serve();
    for (const id of ["crn:1:cost-anomaly/x", "crn:1:user/212605", "123"]) {
      await expect(remove(id)).rejects.toThrow("a budget's CRN");
    }
    expect(stub.calls).toHaveLength(0);
  });

  it.each([false, null, "true"])("does not report %p as deleted", async (deleted) => {
    serve({ deleted });
    await expect(remove()).rejects.toThrow("did not confirm the delete");
  });
});

describe("standalone", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  it("lists the writes only to a client that can be asked", () => {
    const names = (elicitation: boolean) =>
      captureStandaloneTools((server: never) => registerCloudhealthTools(server), {
        elicitation,
      }).tools.names();
    expect(names(false).some((n) => WRITES.includes(n))).toBe(false);
    expect(WRITES.every((n) => names(true).includes(n))).toBe(true);
  });

  it.each<[string, Record<string, unknown>, string, string]>([
    ["cloudhealth_budget_create", CREATE, "cloud:AZURE", "cloud:AWS"],
    [
      "cloudhealth_budget_update",
      { budgetId: BUDGET_ID, name: "New" },
      `budget:${OTHER_ID}`,
      `budget:${BUDGET_ID}`,
    ],
    [
      "cloudhealth_budget_delete",
      { budgetId: BUDGET_ID },
      `budget:${OTHER_ID}`,
      `budget:${BUDGET_ID}`,
    ],
  ])("keeps %s to its scope", async (tool, args, outside, inside) => {
    const stub = serve();
    expect((await standalone(outside, tool, args)).answer).toEqual({
      ok: false,
      error: `out of scope: ${inside} is not in ${SCOPE_ENV}`,
    });
    expect(stub.calls).toHaveLength(0);
    expect((await standalone(inside, tool, args)).answer).toMatchObject({ ok: true });
  });

  it("refuses an empty update before asking anyone", async () => {
    const run = await standalone(`budget:${BUDGET_ID}`, "cloudhealth_budget_update", {
      budgetId: BUDGET_ID,
    });
    expect(run.answer).toMatchObject({ ok: false });
    expect(run.audit.some((e) => e.outcome === "executed")).toBe(false);
  });

  it("records the budget before a delete, and not who made it", async () => {
    serve();
    const run = await standalone(`budget:${BUDGET_ID}`, "cloudhealth_budget_delete", {
      budgetId: BUDGET_ID,
    });
    const recorded = JSON.stringify(run);
    expect(recorded).toContain("1000.5");
    expect(recorded).not.toContain("jane.doe");
  });
});
