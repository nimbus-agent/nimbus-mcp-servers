import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { messageOf } from "../../../shared/error-text.ts";
import { registerKubecostTools } from "../src/tools.ts";
import {
  ACTION,
  BUDGET,
  budgets,
  configured,
  EMAIL,
  KUBECOST_BASE,
  SECRETS,
  SLACK_WEBHOOK,
  TEAMS_SIG_WEBHOOK,
  WEEKLY_BUDGET,
} from "./fixtures.ts";

const WRITES = ["kubecost_budget_create", "kubecost_budget_update", "kubecost_budget_delete"];
const register = (server: never) => registerKubecostTools(server);

const CREATE = {
  name: "budget-rule",
  budgetType: "allocations",
  values: { namespace: ["kubecost"] },
  interval: "monthly",
  intervalDay: 1,
  spendLimit: 400,
};

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

/** The budget list for a GET, `write` for anything else. */
function serveWith(list: unknown, write: StubReply = JSON.stringify(budgets(BUDGET))): FetchStub {
  return serve((req) => (req.method === "GET" ? JSON.stringify(list) : write));
}

function bodyOf(req: RecordedRequest | undefined): unknown {
  return JSON.parse(req?.body ?? "null");
}

function expectNoSecret(value: unknown): void {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const secret of SECRETS) expect(text).not.toContain(secret);
  expect(text).not.toContain("hooks.slack.com");
  expect(text).not.toContain("webhook.office.com");
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(register);
});

afterEach(() => {
  resetConnectorModeForTests();
  http?.restore();
  http = undefined;
});

describe("the budget writes (gateway mode)", () => {
  it("create POSTs the budget with both type fields and kind soft, and no actions", async () => {
    const stub = serve(JSON.stringify(budgets(BUDGET)));
    const answer = await configured(() => tools.callJson("kubecost_budget_create", CREATE));
    expect(`${stub.only.method} ${stub.only.url}`).toBe(`POST ${KUBECOST_BASE}/model/budget`);
    expect(bodyOf(stub.only)).toEqual({
      name: "budget-rule",
      type: "allocations",
      budgetType: "allocations",
      values: { namespace: ["kubecost"] },
      kind: "soft",
      interval: "monthly",
      intervalDay: 1,
      spendLimit: 400,
    });
    expect(answer).toMatchObject({ ok: true, budget: { id: "bdg_1", name: "budget-rule" } });
    expectNoSecret(answer);
  });

  it("create keeps a path prefix, and may leave a weekly reset day to Kubecost", async () => {
    const stub = serve(JSON.stringify(budgets(WEEKLY_BUDGET)));
    await configured(
      () =>
        tools.callJson("kubecost_budget_create", {
          ...CREATE,
          interval: "weekly",
          intervalDay: undefined,
        }),
      { KUBECOST_URL: "https://Host:9443/kubecost" },
    );
    expect(stub.only.url).toBe("https://Host:9443/kubecost/model/budget");
    expect(bodyOf(stub.only)).not.toHaveProperty("intervalDay");
  });

  it("create reads the new budget from an object, the only entry, or the last by name", async () => {
    serve(JSON.stringify({ code: 200, data: BUDGET }));
    expect(await configured(() => tools.callJson("kubecost_budget_create", CREATE))).toMatchObject({
      budget: { id: "bdg_1" },
    });
    serve(JSON.stringify(budgets(WEEKLY_BUDGET, BUDGET, { ...BUDGET, id: "bdg_new" })));
    expect(await configured(() => tools.callJson("kubecost_budget_create", CREATE))).toMatchObject({
      budget: { id: "bdg_new" },
    });
    serve(JSON.stringify(budgets(WEEKLY_BUDGET, { ...WEEKLY_BUDGET, id: "bdg_x" })));
    expect(await configured(() => tools.callJson("kubecost_budget_create", CREATE))).toEqual({
      ok: true,
      budget: null,
    });
  });

  it("create answered {} does not throw: the budget was made", async () => {
    serve("{}");
    expect(await configured(() => tools.callJson("kubecost_budget_create", CREATE))).toEqual({
      ok: true,
      budget: null,
    });
  });

  it("a write answered HTTP 200 with a failing code throws, naming the code", async () => {
    serve(JSON.stringify({ code: 500, message: "budget store unavailable" }));
    await expect(configured(() => tools.call("kubecost_budget_create", CREATE))).rejects.toThrow(
      "Kubecost refused the budget write (code 500): budget store unavailable",
    );
  });

  it("update reads the budget, then POSTs it back with its actions untouched", async () => {
    const stub = serveWith(budgets(BUDGET, WEEKLY_BUDGET), JSON.stringify(budgets(BUDGET)));
    const answer = await configured(() =>
      tools.callJson("kubecost_budget_update", { budgetId: "bdg_1", name: "renamed" }),
    );
    expect(stub.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${KUBECOST_BASE}/model/budgets`,
      `POST ${KUBECOST_BASE}/model/budget`,
    ]);
    const { window: _w, currentSpend: _c, ...kept } = BUDGET;
    expect(bodyOf(stub.calls[1])).toEqual({
      ...kept,
      name: "renamed",
      type: "allocations",
      budgetType: "allocations",
    });
    expect((bodyOf(stub.calls[1]) as { actions: unknown }).actions).toEqual([ACTION]);
    expect(answer).toMatchObject({ ok: true, budget: { id: "bdg_1" } });
    expectNoSecret(answer);
  });

  it("update refuses a budget whose recipients read back masked, before any write", async () => {
    const masked = {
      ...BUDGET,
      actions: [{ ...ACTION, slackWebhooks: ["https://hooks.slack.com/services/T000/****"] }],
    };
    const blank = { ...BUDGET, actions: [{ ...ACTION, emails: [""] }] };
    for (const budget of [masked, blank]) {
      const stub = serveWith(budgets(budget), "{}");
      await expect(
        configured(() => tools.call("kubecost_budget_update", { budgetId: "bdg_1", name: "x" })),
      ).rejects.toThrow(
        "Kubecost returned this budget's alert recipients masked or malformed, so writing it back could break its alerts; change it in the Kubecost UI",
      );
      expect(stub.calls.map((c) => c.method)).toEqual(["GET"]);
    }
  });

  it("update refuses a budget whose webhook does not read back as a URL, before any write", async () => {
    const webhook = "hooks.slack.com/services/T000/B000";
    const budget = { ...BUDGET, actions: [{ ...ACTION, slackWebhooks: [webhook] }] };
    const stub = serveWith(budgets(budget), "{}");
    await expect(
      configured(() => tools.call("kubecost_budget_update", { budgetId: "bdg_1", name: "x" })),
    ).rejects.toThrow("alert recipients masked or malformed");
    expect(stub.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("update sets both type fields from an older budget's `type`", async () => {
    const stub = serveWith(budgets(WEEKLY_BUDGET), JSON.stringify(budgets(WEEKLY_BUDGET)));
    await configured(() =>
      tools.callJson("kubecost_budget_update", { budgetId: "bdg_2", spendLimit: 150 }),
    );
    expect(bodyOf(stub.calls[1])).toMatchObject({
      id: "bdg_2",
      type: "allocations",
      budgetType: "allocations",
      spendLimit: 150,
      intervalDay: 3,
    });
  });

  it("delete reads the budget, then sends DELETE /model/budget?id=", async () => {
    const stub = serveWith(budgets(BUDGET), JSON.stringify({ code: 200, data: [] }));
    const answer = await configured(() =>
      tools.callJson("kubecost_budget_delete", { budgetId: "bdg_1" }),
    );
    expect(stub.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${KUBECOST_BASE}/model/budgets`,
      `DELETE ${KUBECOST_BASE}/model/budget?id=bdg_1`,
    ]);
    expect(answer).toEqual({ ok: true, budgetId: "bdg_1" });
  });

  it("a delete answered HTTP 200 with a failing code throws, naming the code", async () => {
    serveWith(budgets(BUDGET), JSON.stringify({ code: 500, message: "locked" }));
    await expect(
      configured(() => tools.call("kubecost_budget_delete", { budgetId: "bdg_1" })),
    ).rejects.toThrow("Kubecost refused the budget delete (code 500): locked");
  });

  it("update and delete of an unknown id make only the GET", async () => {
    for (const [tool, args] of [
      ["kubecost_budget_update", { budgetId: "bdg_9", name: "x" }],
      ["kubecost_budget_delete", { budgetId: "bdg_9" }],
    ] as const) {
      const stub = serveWith(budgets(BUDGET));
      await expect(configured(() => tools.call(tool, args))).rejects.toThrow(
        "no Kubecost budget bdg_9",
      );
      expect(stub.calls.map((c) => c.method)).toEqual(["GET"]);
    }
  });

  it("scrubs an error reply that echoes the budget's recipients", async () => {
    const echoed = JSON.stringify({
      error: "invalid budget",
      actions: [{ emails: [EMAIL], slackWebhooks: [SLACK_WEBHOOK] }],
      teams: TEAMS_SIG_WEBHOOK,
    }).replaceAll("&", "\\u0026");
    serveWith(budgets(BUDGET), { status: 400, body: echoed });
    const message = await configured(() =>
      tools.call("kubecost_budget_update", { budgetId: "bdg_1", name: "x" }),
    ).then(
      () => "no error",
      (e: unknown) => messageOf(e),
    );
    expect(message).toContain("400");
    expect(message).toContain("<url>");
    expect(message).toContain("<email>");
    expectNoSecret(message);
  });

  it("re-checks a new reset day against the budget's own interval, after the read", async () => {
    const stub = serveWith(budgets(WEEKLY_BUDGET));
    await expect(
      configured(() => tools.call("kubecost_budget_update", { budgetId: "bdg_2", intervalDay: 9 })),
    ).rejects.toThrow("a weekly budget's intervalDay is 0 (Sunday) to 6 (Saturday)");
    expect(stub.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  describe("refuses before any request", () => {
    const refusals: [string, string, string, Record<string, unknown>][] = [
      [
        "a weekly day past Saturday",
        "a weekly budget's intervalDay is 0 (Sunday) to 6 (Saturday)",
        "kubecost_budget_create",
        { ...CREATE, interval: "weekly", intervalDay: 7 },
      ],
      [
        "a monthly day 0",
        "a monthly budget's intervalDay is a day of the month, 1 to 31",
        "kubecost_budget_create",
        { ...CREATE, intervalDay: 0 },
      ],
      [
        "a monthly create with no reset day",
        "a monthly budget needs intervalDay (the day of the month it resets)",
        "kubecost_budget_create",
        { ...CREATE, intervalDay: undefined },
      ],
      [
        "an update with nothing to change",
        "give at least one of name, values, interval, intervalDay or spendLimit to change",
        "kubecost_budget_update",
        { budgetId: "bdg_1" },
      ],
      [
        "a new interval without its reset day",
        "give intervalDay with a new interval",
        "kubecost_budget_update",
        { budgetId: "bdg_1", interval: "weekly" },
      ],
      [
        "a new weekly interval with a monthly day",
        "a weekly budget's intervalDay is 0 (Sunday) to 6 (Saturday)",
        "kubecost_budget_update",
        { budgetId: "bdg_1", interval: "weekly", intervalDay: 15 },
      ],
      [
        "a fractional spend limit",
        "expected int",
        "kubecost_budget_create",
        { ...CREATE, spendLimit: 10.5 },
      ],
      [
        "a category that is not a name",
        "a workload category such as namespace, cluster or label:<name>",
        "kubecost_budget_create",
        { ...CREATE, values: { "bad key": ["x"] } },
      ],
      [
        "a control character in a name it covers",
        "a name with no control characters",
        "kubecost_budget_create",
        { ...CREATE, values: { namespace: ["a\nb"] } },
      ],
      [
        "no category",
        "values takes 1 to 20 categories",
        "kubecost_budget_create",
        { ...CREATE, values: {} },
      ],
    ];
    for (const [what, message, tool, args] of refusals) {
      it(what, async () => {
        const stub = serveWith(budgets(BUDGET));
        await expect(configured(() => tools.call(tool, args))).rejects.toThrow(message);
        expect(stub.calls).toHaveLength(0);
      });
    }

    it("a budget id outside the id alphabet, on update and delete", async () => {
      const stub = serveWith(budgets(BUDGET));
      for (const bad of ["a&id=b", "../x", "a b", "x".repeat(129)]) {
        for (const tool of ["kubecost_budget_update", "kubecost_budget_delete"]) {
          await expect(
            configured(() => tools.call(tool, { budgetId: bad, name: "x" })),
          ).rejects.toThrow(
            "a Kubecost budget id: letters, digits, '_' and '-' only, 1 to 128 characters",
          );
        }
      }
      expect(stub.calls).toHaveLength(0);
    });
  });
});

describe("the budget writes (standalone mode)", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  it("are listed only to a client that can ask a human", async () => {
    await configured(async () => {
      const blind = captureStandaloneTools(register, { elicitation: false }).tools;
      expect(blind.names().some((n) => WRITES.includes(n))).toBe(false);
      const asking = captureStandaloneTools(register, { elicitation: true }).tools;
      expect(WRITES.every((n) => asking.names().includes(n))).toBe(true);
    });
  });

  it("creates under the instance: scope of the URL's lowercased host, and refuses another", async () => {
    const stub = serve(JSON.stringify(budgets(BUDGET)));
    const env = { KUBECOST_URL: "https://Host:9443/kubecost" };
    const run = await configured(
      () =>
        approvedStandaloneWrite(
          register,
          { NIMBUS_MCP_KUBECOST_WRITE_SCOPE: "instance:host:9443" },
          "kubecost_budget_create",
          CREATE,
        ),
      env,
    );
    expect(run.answer).toMatchObject({ ok: true, budget: { id: "bdg_1" } });
    expect(run.chain.ok).toBe(true);
    const out = await configured(
      () =>
        approvedStandaloneWrite(
          register,
          { NIMBUS_MCP_KUBECOST_WRITE_SCOPE: "instance:other:9443" },
          "kubecost_budget_create",
          CREATE,
        ),
      env,
    );
    expect(out.answer).toEqual({
      ok: false,
      error: "out of scope: instance:host:9443 is not in NIMBUS_MCP_KUBECOST_WRITE_SCOPE",
    });
    expect(stub.calls.map((c) => c.method)).toEqual(["POST"]);
  });

  it("records an update's budget first, with no recipient in it, and refuses another budget", async () => {
    const stub = serveWith(budgets(BUDGET), JSON.stringify(budgets(BUDGET)));
    const scope = { NIMBUS_MCP_KUBECOST_WRITE_SCOPE: "budget:bdg_1" };
    const run = await configured(() =>
      approvedStandaloneWrite(register, scope, "kubecost_budget_update", {
        budgetId: "bdg_1",
        spendLimit: 500,
      }),
    );
    expect(run.answer).toMatchObject({ ok: true });
    const executed = run.audit.find((e) => e.outcome === "executed");
    expect(executed?.detail["preState"]).toMatchObject({
      id: "bdg_1",
      name: "budget-rule",
      limit: 400,
    });
    expectNoSecret(executed?.detail["preState"]);
    expectNoSecret(run.answer);
    expect(
      (bodyOf(stub.calls.find((c) => c.method === "POST")) as { actions: unknown }).actions,
    ).toEqual([ACTION]);
    const other = await configured(() =>
      approvedStandaloneWrite(register, scope, "kubecost_budget_delete", { budgetId: "bdg_2" }),
    );
    expect(other.answer).toEqual({
      ok: false,
      error: "out of scope: budget:bdg_2 is not in NIMBUS_MCP_KUBECOST_WRITE_SCOPE",
    });
  });
});
