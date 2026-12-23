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
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerFirehydrantTools } from "../src/tools.ts";

const KEY = "fhb-fake-key-value";
const ID = "0b8a7c1e-1111-4222-8333-444455556666";
const URL_OF = `https://api.firehydrant.io/v1/incidents/${ID}`;
const ENV = { FIREHYDRANT_API_KEY: KEY };
const AT = "2026-12-20T10:00:00Z";
const PERSON = { id: "u1", name: "Sam Doe", email: "sam@example.test" };

let http: FetchStub | undefined;
let tools: CapturedTools;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

type Stage = "active" | "resolved" | "closed";

/** An incident whose milestones carry an organisation's own names; only the phases are standard. */
function incident(stage: Stage, over: Record<string, unknown> = {}): Record<string, unknown> {
  const done = (when: boolean) => (when ? AT : null);
  const phase = (name: string, type: string, slug: string, occurred: string | null) => ({
    id: slug,
    name,
    type,
    milestones: [{ name: slug, slug, occurred_at: occurred, updated_by: PERSON }],
  });
  return {
    id: ID,
    number: 42,
    name: "Checkout down",
    summary: "5xx on checkout",
    description: "",
    severity: "SEV1",
    priority: "P1",
    active: stage === "active",
    current_milestone: stage,
    started_at: AT,
    created_by: PERSON,
    last_note: { body: "n", author: PERSON },
    role_assignments: [{ user: PERSON }],
    tag_list: ["checkout"],
    services: [{ id: "s1", name: "checkout-api" }],
    environments: [{ id: "e1", name: "production" }],
    incident_tickets: [{ summary: "Fix it", state: "open", type: "task", created_by: PERSON }],
    lifecycle_phases: [
      phase("Active", "active", "triage", AT),
      phase("Post-Incident", "post_incident", "all-clear", done(stage !== "active")),
      phase("Closed", "closed", "filed", done(stage === "closed")),
    ],
    ...over,
  };
}

/** FireHydrant with one incident that moves to `to` when the PUT answers 200. */
function hydrant(from: Stage, to: Stage): FetchStub {
  let stage = from;
  return serve((req) => {
    if (req.method === "PUT") stage = to;
    return JSON.stringify(incident(stage));
  });
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerFirehydrantTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("reads", () => {
  it("gets one incident, without any person FireHydrant names on it", async () => {
    const stub = serve(JSON.stringify(incident("active")));
    await withEnv(ENV, async () => {
      const got = await tools.callJson("firehydrant_incident_get", { incidentId: ID });
      expect(got).toMatchObject({
        id: ID,
        number: 42,
        name: "Checkout down",
        summary: "5xx on checkout",
        severity: "SEV1",
        current_milestone: "active",
        tags: ["checkout"],
        services: ["checkout-api"],
        environments: ["production"],
        tickets: [{ summary: "Fix it", state: "open", type: "task" }],
      });
      expect(JSON.stringify(got)).not.toMatch(/Sam Doe|sam@example/);
    });
    expect(stub.calls.map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${URL_OF}`]);
    expect(stub.calls[0]?.headers["authorization"]).toBe(`Bearer ${KEY}`);
  });

  it("lists one page with its filters, and no person", async () => {
    const stub = serve(
      JSON.stringify({
        data: [incident("active"), null],
        pagination: { count: 2, page: 2, items: 2, pages: 2, next: null, last: 2 },
      }),
    );
    await withEnv(ENV, async () => {
      const got = (await tools.callJson("firehydrant_incidents_list", {
        page: 2,
        perPage: 200,
        updatedAfter: AT,
        updatedBefore: "2026-12-21T10:00:00+02:00",
        query: "checkout & cart",
      })) as { incidents: unknown[]; pagination: unknown };
      expect(got.incidents).toHaveLength(2);
      expect(got.pagination).toEqual({ count: 2, page: 2, items: 2, pages: 2, next: null });
      expect(JSON.stringify(got)).not.toMatch(/Sam Doe|sam@example/);
    });
    const params = new URL(stub.calls[0]?.url ?? "").searchParams;
    expect(Object.fromEntries(params)).toEqual({
      page: "2",
      per_page: "200",
      updated_after: AT,
      updated_before: "2026-12-21T10:00:00+02:00",
      query: "checkout & cart",
    });
  });

  it("cuts long text and long lists and says so", async () => {
    serve(
      JSON.stringify(
        incident("active", {
          description: "d".repeat(20_000),
          tag_list: Array.from({ length: 60 }, (_, i) => `t${String(i)}`),
        }),
      ),
    );
    await withEnv(ENV, async () => {
      const got = (await tools.callJson("firehydrant_incident_get", { incidentId: ID })) as {
        description: string;
        tags: string[];
      };
      expect(got.description).toBe(`${"d".repeat(16_384)}...[truncated]`);
      expect(got.tags).toHaveLength(50);
      expect(got).toMatchObject({ tagsNotShown: 10 });
    });
  });

  it("refuses a reply about another incident, a malformed one, and says why a request failed", async () => {
    await withEnv(ENV, async () => {
      serve(JSON.stringify(incident("active", { id: "other" })));
      await expect(tools.call("firehydrant_incident_get", { incidentId: ID })).rejects.toThrow(
        "the reply is not about this incident",
      );
      serve("<html>");
      await expect(tools.call("firehydrant_incident_get", { incidentId: ID })).rejects.toThrow(
        "malformed response",
      );
      serve("{}");
      await expect(tools.call("firehydrant_incidents_list", {})).rejects.toThrow(
        "malformed response",
      );
      serve({ status: 429, body: '{"error":"rate limit exceeded"}' });
      await expect(tools.call("firehydrant_incidents_list", {})).rejects.toThrow(
        /^FireHydrant 429: rate limit exceeded$/,
      );
    });
  });

  it("refuses an id that is not one, and a missing key, before any request", async () => {
    const stub = serve("{}");
    await withEnv(ENV, async () => {
      for (const incidentId of ["..", "a/b", "a?b", "", "x".repeat(65)]) {
        await expect(tools.call("firehydrant_incident_close", { incidentId })).rejects.toThrow(
          /a FireHydrant incident id/,
        );
      }
    });
    await withEnv({ FIREHYDRANT_API_KEY: undefined }, async () => {
      await expect(tools.call("firehydrant_incident_close", { incidentId: ID })).rejects.toThrow(
        "FIREHYDRANT_API_KEY is not set",
      );
    });
    expect(stub.calls).toEqual([]);
  });
});

for (const [tool, verb, from, to] of [
  ["firehydrant_incident_resolve", "resolve", "active", "resolved"],
  ["firehydrant_incident_close", "close", "resolved", "closed"],
] as const) {
  describe(tool, () => {
    it("reads, PUTs without emailing subscribers, and reads back", async () => {
      const stub = hydrant(from, to);
      await withEnv(ENV, async () => {
        expect(await tools.callJson(tool, { incidentId: ID })).toEqual({
          ok: true,
          incidentId: ID,
          name: "Checkout down",
          previousMilestone: from,
          milestone: to,
          confirmed: true,
        });
      });
      expect(stub.calls.map((c) => `${c.method} ${c.url}`)).toEqual([
        `GET ${URL_OF}`,
        `PUT ${URL_OF}/${verb}`,
        `GET ${URL_OF}`,
      ]);
      expect(JSON.parse(String(stub.calls[1]?.body))).toEqual({ notify_email_subscribers: false });
    });

    it("refuses an incident that is already that far", async () => {
      const stub = serve(JSON.stringify(incident(to)));
      await withEnv(ENV, async () => {
        await expect(tools.call(tool, { incidentId: ID })).rejects.toThrow(
          `already ${verb}d (milestone ${to}); nothing was changed`,
        );
      });
      expect(stub.calls).toHaveLength(1);
    });

    it("refuses when the lifecycle does not have the phase, so nothing can be told", async () => {
      for (const lifecycle_phases of [null, [], [{ name: "Active", type: "active" }]]) {
        const stub = serve(JSON.stringify(incident(from, { lifecycle_phases })));
        await withEnv(ENV, async () => {
          await expect(tools.call(tool, { incidentId: ID })).rejects.toThrow(/cannot be told/);
        });
        expect(stub.calls).toHaveLength(1);
      }
    });

    it("says whether a failed change can have been applied", async () => {
      for (const [status, message] of [
        [422, `FireHydrant 422: no; the ${verb} was not applied`],
        [500, `FireHydrant 500: no; the ${verb} may have been applied`],
      ] as const) {
        serve((req) =>
          req.method === "PUT"
            ? { status, body: '{"error":"no"}' }
            : JSON.stringify(incident(from)),
        );
        await withEnv(ENV, async () => {
          await expect(tools.call(tool, { incidentId: ID })).rejects.toThrow(message);
        });
      }
    });

    it("is unconfirmed when the read-back fails or shows no change", async () => {
      let sent = false;
      serve((req) => {
        if (req.method === "PUT") sent = true;
        else if (sent) return { status: 503, body: "" };
        return JSON.stringify(incident(from));
      });
      await withEnv(ENV, async () => {
        expect(await tools.callJson(tool, { incidentId: ID })).toMatchObject({
          confirmed: false,
          confirmError: "FireHydrant 503",
        });
        hydrant(from, from);
        expect(await tools.callJson(tool, { incidentId: ID })).toMatchObject({ confirmed: false });
      });
    });

    it("standalone: runs approved and in scope, the audit naming no person", async () => {
      resetConnectorModeForTests();
      setConnectorMode("standalone");
      hydrant(from, to);
      await withEnv(ENV, async () => {
        const run = await approvedStandaloneWrite(
          registerFirehydrantTools,
          { NIMBUS_MCP_FIREHYDRANT_WRITE_SCOPE: `incident:${ID}` },
          tool,
          { incidentId: ID },
        );
        expect(run.answer).toMatchObject({ confirmed: true });
        const executed = run.audit.find((e) => e.outcome === "executed");
        expect(executed?.detail["preState"]).toMatchObject({ id: ID, current_milestone: from });
        expect(JSON.stringify(run.audit)).not.toMatch(/sam@example/);
      });
    });
  });
}

it("a resolve is refused on a closed incident whose resolved milestone was skipped", async () => {
  const phases = (incident("active")["lifecycle_phases"] as Array<Record<string, unknown>>).map(
    (p) => (p["type"] === "closed" ? { ...p, milestones: [{ occurred_at: AT }] } : p),
  );
  serve(JSON.stringify(incident("active", { lifecycle_phases: phases })));
  await withEnv(ENV, async () => {
    await expect(tools.call("firehydrant_incident_resolve", { incidentId: ID })).rejects.toThrow(
      /already resolved/,
    );
  });
});

it("standalone: offers only the reads to a client that cannot ask a person", async () => {
  resetConnectorModeForTests();
  setConnectorMode("standalone");
  await withEnv({ NIMBUS_MCP_FIREHYDRANT_WRITE_SCOPE: `incident:${ID}` }, () => {
    const blind = captureStandaloneTools(registerFirehydrantTools, { elicitation: false }).tools;
    expect(blind.names()).toEqual(["firehydrant_incident_get", "firehydrant_incidents_list"]);
  });
});
