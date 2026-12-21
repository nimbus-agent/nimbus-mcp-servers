import { describe, expect, it } from "bun:test";
import { approvedStandaloneWrite, withEnv } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerAzureTools } from "../src/tools.ts";
import { DOC_REC, REC_ID } from "./azure-fixtures.ts";
import { ARM, armCalls, azure, SP, SUB, text, useAzureTools } from "./azure-harness.ts";

const t = useAzureTools(() => setConnectorMode("gateway"));
const call = (tool: string, args: Record<string, unknown>) =>
  text(() => t.tools().call(tool, args));
const UUID_RE =
  /\/suppressions\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\?api-version=2026-10-01$/;
const LIST_URL = `${ARM}/subscriptions/${SUB}/providers/Microsoft.Advisor/suppressions?api-version=2026-10-01`;

describe("postpone and dismiss", () => {
  it("postpone PUTs a fresh suppression with a ttl of the days given", async () => {
    const stub = azure(() => "{}");
    const out = JSON.parse(
      await call("azure_advisor_recommendation_postpone", { id: REC_ID, days: 7 }),
    );
    const [put] = armCalls(stub);
    expect(put?.method).toBe("PUT");
    expect(put?.url.startsWith(`${ARM}${REC_ID}/suppressions/`)).toBe(true);
    expect(put?.url).toMatch(UUID_RE);
    expect(JSON.parse(put?.body ?? "{}")).toEqual({ properties: { ttl: "07:00:00:00" } });
    expect(out).toMatchObject({ ok: true, id: REC_ID, postponedDays: 7 });
  });

  it("dismiss PUTs a suppression with no ttl", async () => {
    const stub = azure(() => "{}");
    expect(
      JSON.parse(await call("azure_advisor_recommendation_dismiss", { id: REC_ID })),
    ).toMatchObject({
      ok: true,
      id: REC_ID,
    });
    expect(JSON.parse(armCalls(stub)[0]?.body ?? "{}")).toEqual({ properties: {} });
  });

  it("refuses days outside 1-90 and an id that is not a recommendation, before any request", async () => {
    const stub = azure(() => "{}");
    expect(await call("azure_advisor_recommendation_postpone", { id: REC_ID, days: 91 })).toContain(
      "days",
    );
    expect(
      await call("azure_advisor_recommendation_dismiss", { id: `/subscriptions/${SUB}` }),
    ).toContain("recommendation id");
    expect(armCalls(stub)).toHaveLength(0);
  });
});

describe("reactivate", () => {
  const sup = (name: string, of = REC_ID) => ({ id: `${of}/suppressions/${name}`, name });

  it("deletes each suppression of this recommendation, matched without regard to case, across pages", async () => {
    const stub = azure((req) => {
      if (req.method === "DELETE") return { status: 200, body: "" };
      if (req.url === LIST_URL) {
        return JSON.stringify({
          value: [sup("s1", REC_ID.toLowerCase()), sup("other", `${REC_ID}x`)],
          nextLink: `${ARM}/subscriptions/${SUB}/providers/Microsoft.Advisor/suppressions?$skipToken=p2`,
        });
      }
      return JSON.stringify({ value: [sup("s2")] });
    });
    const out = JSON.parse(await call("azure_advisor_recommendation_reactivate", { id: REC_ID }));
    expect(out).toEqual({ ok: true, id: REC_ID, reactivated: 2, failed: [] });
    const calls = armCalls(stub);
    expect(calls[1]?.url).toBe(`${LIST_URL}&$skipToken=p2`);
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual([
      `${ARM}${REC_ID}/suppressions/s1?api-version=2026-10-01`,
      `${ARM}${REC_ID}/suppressions/s2?api-version=2026-10-01`,
    ]);
  });

  it("a suppression id with more than one segment after /suppressions/ is ignored", async () => {
    const stub = azure(() =>
      JSON.stringify({ value: [{ id: `${REC_ID}/suppressions/a/../../x` }] }),
    );
    const out = JSON.parse(await call("azure_advisor_recommendation_reactivate", { id: REC_ID }));
    expect(out).toMatchObject({ reactivated: 0 });
    expect(armCalls(stub).filter((c) => c.method === "DELETE")).toHaveLength(0);
  });

  it("one failed delete is listed, after the others are tried", async () => {
    azure((req) => {
      if (req.method === "DELETE")
        return req.url.includes("/s1?") ? { status: 500, body: "boom" } : { status: 204, body: "" };
      return JSON.stringify({ value: [sup("s1"), sup("s2")] });
    });
    const out = JSON.parse(await call("azure_advisor_recommendation_reactivate", { id: REC_ID }));
    expect(out).toMatchObject({ ok: false, partial: true, reactivated: 1 });
    expect(out.failed).toEqual([{ suppression: "s1", error: expect.stringContaining("500") }]);
  });

  it("every delete failing is not ok and not partial", async () => {
    azure((req) =>
      req.method === "DELETE"
        ? { status: 403, body: "no" }
        : JSON.stringify({ value: [sup("s1")] }),
    );
    const out = JSON.parse(await call("azure_advisor_recommendation_reactivate", { id: REC_ID }));
    expect(out).toMatchObject({ ok: false, reactivated: 0 });
    expect(out.partial).toBeUndefined();
  });

  it("a suppression listed on two pages is deleted once", async () => {
    const stub = azure((req) => {
      if (req.method === "DELETE") return { status: 200, body: "" };
      return req.url === LIST_URL
        ? JSON.stringify({ value: [sup("s1")], nextLink: `${ARM}/x?$skipToken=p2` })
        : JSON.stringify({ value: [sup("s1")] });
    });
    const out = JSON.parse(await call("azure_advisor_recommendation_reactivate", { id: REC_ID }));
    expect(out).toEqual({ ok: true, id: REC_ID, reactivated: 1, failed: [] });
    expect(armCalls(stub).filter((c) => c.method === "DELETE")).toHaveLength(1);
  });

  it("none found says so without a delete; a list not read to its end says that instead", async () => {
    let stub = azure(() => JSON.stringify({ value: [] }));
    expect(await call("azure_advisor_recommendation_reactivate", { id: REC_ID })).toContain(
      "no postpone or dismissal found",
    );
    expect(armCalls(stub).filter((c) => c.method === "DELETE")).toHaveLength(0);
    let page = 0;
    stub = azure(() => {
      page += 1;
      return JSON.stringify({ value: [], nextLink: `${ARM}/x?$skipToken=t${String(page)}` });
    });
    const out = await call("azure_advisor_recommendation_reactivate", { id: REC_ID });
    expect(out).toContain("not read to its end");
    expect(armCalls(stub)).toHaveLength(10);
  });

  it("a repeated page token stops the walk", async () => {
    const stub = azure(() => JSON.stringify({ value: [], nextLink: `${ARM}/x?$skipToken=same` }));
    await call("azure_advisor_recommendation_reactivate", { id: REC_ID });
    expect(armCalls(stub)).toHaveLength(2);
  });
});

describe("the Advisor writes standalone", () => {
  it("record the recommendation they change, and refuse one out of scope without a request", async () => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
    const stub = azure((req) => (req.method === "GET" ? JSON.stringify(DOC_REC) : "{}"));
    const run = await withEnv(SP, () =>
      approvedStandaloneWrite(
        registerAzureTools,
        { NIMBUS_MCP_AZURE_WRITE_SCOPE: `advisor-recommendation:${REC_ID}` },
        "azure_advisor_recommendation_dismiss",
        { id: REC_ID },
      ),
    );
    expect(run.answer).toMatchObject({ ok: true });
    expect(run.audit.find((e) => e.outcome === "executed")?.detail["preState"]).toEqual(DOC_REC);
    const before = armCalls(stub).length;
    const out = await withEnv(SP, () =>
      approvedStandaloneWrite(
        registerAzureTools,
        { NIMBUS_MCP_AZURE_WRITE_SCOPE: "advisor-recommendation:other" },
        "azure_advisor_recommendation_postpone",
        { id: REC_ID, days: 3 },
      ),
    );
    expect(out.answer).toMatchObject({ ok: false, error: expect.stringContaining("out of scope") });
    expect(armCalls(stub)).toHaveLength(before);
  });
});
