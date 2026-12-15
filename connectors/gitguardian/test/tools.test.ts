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
import { GITGUARDIAN_TOOL_NAMES, registerGitguardianTools } from "../src/tools.ts";
import { plantedIncident, plantedOccurrence } from "./fixtures.ts";

const API = "https://api.gitguardian.com/v1";

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

function configured<T>(fn: () => Promise<T>): Promise<T> {
  return withEnv({ GITGUARDIAN_API_KEY: "gg_test_key", GITGUARDIAN_API_URL: undefined }, fn);
}

function json(body: unknown, headers?: Record<string, string>): StubReply {
  return {
    body: JSON.stringify(body),
    ...(headers === undefined ? {} : { headers }),
  };
}

function params(req: RecordedRequest): Record<string, string> {
  return Object.fromEntries(new URL(req.url).searchParams);
}

async function text(name: string, args: unknown): Promise<string> {
  const result = await tools.call(name, args);
  return result.content[0]?.text ?? "";
}

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerGitguardianTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("registration", () => {
  it("registers the four read tools and the one write tool", () => {
    expect(tools.registrationOrder()).toEqual([...GITGUARDIAN_TOOL_NAMES]);
    expect(tools.names()).toEqual([
      "gitguardian_get",
      "gitguardian_incident_set_status",
      "gitguardian_list",
      "gitguardian_occurrence_list",
      "gitguardian_search",
    ]);
  });
});

describe("gitguardian_list", () => {
  it("sends the token and defaults per_page to 50 on the fixed path", async () => {
    const stub = serve(json([plantedIncident()]));
    await configured(() => tools.call("gitguardian_list", {}));
    expect(stub.only.url.startsWith(`${API}/incidents/secrets?`)).toBe(true);
    expect(stub.only.headers["authorization"]).toBe("Token gg_test_key");
    expect(params(stub.only)).toEqual({ per_page: "50" });
  });

  it("maps every filter, one value each", async () => {
    const stub = serve(json([]));
    await configured(() =>
      tools.call("gitguardian_list", {
        status: "ASSIGNED",
        severity: "critical",
        validity: "no_checker",
        date_after: "2026-01-01T00:00:00Z",
        date_before: "2026-12-01T00:00:00Z",
        ordering: "-risk_score",
        per_page: 100,
        cursor: "abc",
      }),
    );
    expect(params(stub.only)).toEqual({
      status: "ASSIGNED",
      severity: "critical",
      validity: "no_checker",
      date_after: "2026-01-01T00:00:00Z",
      date_before: "2026-12-01T00:00:00Z",
      ordering: "-risk_score",
      per_page: "100",
      cursor: "abc",
    });
  });

  it("refuses a list-valued filter and an out-of-range per_page by schema", async () => {
    serve(json([]));
    await configured(async () => {
      await expect(
        tools.call("gitguardian_list", { status: ["TRIGGERED", "ASSIGNED"] }),
      ).rejects.toThrow();
      await expect(tools.call("gitguardian_list", { per_page: 101 })).rejects.toThrow();
      await expect(tools.call("gitguardian_list", { per_page: 0 })).rejects.toThrow();
      await expect(tools.call("gitguardian_list", { ordering: "secret_hash" })).rejects.toThrow();
    });
    expect(http?.calls).toHaveLength(0);
  });

  it("returns shaped incidents and the next cursor", async () => {
    serve(
      json([plantedIncident()], {
        link: `<${API}/incidents/secrets?cursor=NEXT123&per_page=50>; rel="next"`,
      }),
    );
    const out = (await configured(() => tools.callJson("gitguardian_list", {}))) as {
      incidents: Record<string, unknown>[];
      next_cursor: string | null;
    };
    expect(out.next_cursor).toBe("NEXT123");
    expect(out.incidents).toHaveLength(1);
    expect(out.incidents[0]?.["id"]).toBe(4242);
    expect("secret_hash" in (out.incidents[0] ?? {})).toBe(false);
  });
});

describe("gitguardian_get", () => {
  it("fetches one incident with with_occurrences=0, shaped", async () => {
    const stub = serve(json(plantedIncident()));
    const out = (await configured(() => tools.callJson("gitguardian_get", { id: 4242 }))) as Record<
      string,
      unknown
    >;
    expect(stub.only.url).toBe(`${API}/incidents/secrets/4242?with_occurrences=0`);
    expect(stub.only.headers["authorization"]).toBe("Token gg_test_key");
    expect(out["id"]).toBe(4242);
    expect(out["detector"]).toEqual({
      name: "slack_bot_token",
      display_name: "Slack Bot Token",
      nature: "specific",
      family: "api",
    });
  });

  it("refuses an id above Number.MAX_SAFE_INTEGER on every tool that takes one", async () => {
    serve(json(plantedIncident()));
    await configured(async () => {
      for (const big of [1e21, 2 ** 53]) {
        await expect(tools.call("gitguardian_get", { id: big })).rejects.toThrow();
        await expect(
          tools.call("gitguardian_occurrence_list", { incident_id: big }),
        ).rejects.toThrow();
        await expect(
          tools.call("gitguardian_incident_set_status", { id: big, status: "TRIGGERED" }),
        ).rejects.toThrow();
      }
    });
    expect(http?.calls).toHaveLength(0);
  });

  it("refuses a non-integer id by schema", async () => {
    serve(json(plantedIncident()));
    await configured(async () => {
      await expect(tools.call("gitguardian_get", { id: "4242/../x" })).rejects.toThrow();
      await expect(tools.call("gitguardian_get", { id: 1.5 })).rejects.toThrow();
      await expect(tools.call("gitguardian_get", { id: -1 })).rejects.toThrow();
      await expect(tools.call("gitguardian_get", {})).rejects.toThrow();
    });
    expect(http?.calls).toHaveLength(0);
  });
});

describe("gitguardian_occurrence_list", () => {
  it("sends incident_id, per_page and cursor, and returns shaped occurrences", async () => {
    const stub = serve(
      json([plantedOccurrence()], { link: `<${API}/occurrences/secrets?cursor=OC2>; rel="next"` }),
    );
    const out = (await configured(() =>
      tools.callJson("gitguardian_occurrence_list", {
        incident_id: 4242,
        per_page: 20,
        cursor: "OC1",
      }),
    )) as { occurrences: Record<string, unknown>[]; next_cursor: string | null };
    expect(stub.only.url.startsWith(`${API}/occurrences/secrets?`)).toBe(true);
    expect(params(stub.only)).toEqual({ incident_id: "4242", per_page: "20", cursor: "OC1" });
    expect(stub.only.headers["authorization"]).toBe("Token gg_test_key");
    expect(out.next_cursor).toBe("OC2");
    expect(out.occurrences[0]?.["filepath"]).toBe("config.py");
  });

  it("requires an integer incident_id and defaults per_page to 50", async () => {
    const stub = serve(json([]));
    await configured(async () => {
      await expect(tools.call("gitguardian_occurrence_list", {})).rejects.toThrow();
      await expect(
        tools.call("gitguardian_occurrence_list", { incident_id: "7" }),
      ).rejects.toThrow();
      await tools.call("gitguardian_occurrence_list", { incident_id: 7 });
    });
    expect(params(stub.only)).toEqual({ incident_id: "7", per_page: "50" });
  });
});

describe("gitguardian_search", () => {
  function twoStatuses(): FetchStub {
    return serve((req) => {
      const status = params(req)["status"];
      if (status === "TRIGGERED") {
        return json([
          plantedIncident({ id: 1, incident_name: "Slack token in api" }),
          plantedIncident({ id: 2, incident_name: "AWS key in web" }),
        ]);
      }
      if (status === "ASSIGNED") {
        return json([
          plantedIncident({ id: 2, incident_name: "AWS key in web" }),
          plantedIncident({
            id: 3,
            incident_name: "Other",
            detector: { display_name: "Stripe Key" },
          }),
        ]);
      }
      return undefined;
    });
  }

  it("makes exactly two calls (TRIGGERED, ASSIGNED), 100 per page, and merges by id", async () => {
    const stub = twoStatuses();
    const out = (await configured(() => tools.callJson("gitguardian_search", { query: "e" }))) as {
      matches: { id: number }[];
    };
    expect(stub.calls).toHaveLength(2);
    expect(stub.calls.map((c) => params(c)["status"])).toEqual(["TRIGGERED", "ASSIGNED"]);
    for (const c of stub.calls) {
      expect(params(c)["per_page"]).toBe("100");
      expect(c.headers["authorization"]).toBe("Token gg_test_key");
      expect(c.url.startsWith(`${API}/incidents/secrets?`)).toBe(true);
    }
    expect(out.matches.map((m) => m.id).sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  it("matches incident_name and detector.display_name, case-insensitively", async () => {
    twoStatuses();
    const byName = (await configured(() =>
      tools.callJson("gitguardian_search", { query: "AWS KEY" }),
    )) as { matches: { id: number }[] };
    expect(byName.matches.map((m) => m.id)).toEqual([2]);
    const byDetector = (await configured(() =>
      tools.callJson("gitguardian_search", { query: "stripe" }),
    )) as { matches: { id: number }[] };
    expect(byDetector.matches.map((m) => m.id)).toEqual([3]);
  });

  it("honours limit", async () => {
    twoStatuses();
    const out = (await configured(() =>
      tools.callJson("gitguardian_search", { query: "e", limit: 1 }),
    )) as { matches: unknown[] };
    expect(out.matches).toHaveLength(1);
  });

  it("keeps a row whose id is not a number once each, and merges the rest by id", async () => {
    serve((req) =>
      params(req)["status"] === "TRIGGERED"
        ? json([
            plantedIncident({ id: "x", incident_name: "alpha one" }),
            plantedIncident({ id: null, incident_name: "alpha two" }),
            plantedIncident({ id: 5, incident_name: "alpha five" }),
          ])
        : json([
            plantedIncident({ id: 5, incident_name: "alpha five" }),
            plantedIncident({ id: "x", incident_name: "alpha three" }),
          ]),
    );
    const out = (await configured(() =>
      tools.callJson("gitguardian_search", { query: "alpha" }),
    )) as {
      matches: { incident_name: string }[];
    };
    expect(out.matches.map((m) => m.incident_name)).toEqual([
      "alpha one",
      "alpha two",
      "alpha five",
      "alpha three",
    ]);
  });

  it("cannot match a dropped field", async () => {
    // The name is over the 200 cap, with a planted tail the shaped object no longer holds.
    const longName = "n".repeat(250) + "PLANT-TAIL";
    serve(json([plantedIncident({ incident_name: longName })]));
    for (const query of ["PLANT-HASH-1", "PLANT-SHARE-4", "PLANT-ID-3", "PLANT-7", "PLANT-TAIL"]) {
      const out = await configured(() => tools.callJson("gitguardian_search", { query }));
      expect(out).toEqual({ matches: [] });
    }
  });
});

describe("no planted value reaches any tool result", () => {
  it("covers all four tools over the planted fixtures", async () => {
    serve((req) => {
      if (req.url.includes("/occurrences/")) return json([plantedOccurrence()]);
      if (/incidents\/secrets\/\d+/.test(req.url)) return json(plantedIncident());
      return json([plantedIncident()], {
        link: `<${API}/incidents/secrets?cursor=NEXTCUR>; rel="next"`,
      });
    });
    const outputs = await configured(async () => [
      await text("gitguardian_list", {}),
      await text("gitguardian_get", { id: 4242 }),
      await text("gitguardian_occurrence_list", { incident_id: 4242 }),
      await text("gitguardian_search", { query: "Slack" }),
    ]);
    expect(outputs[0]).toContain("Slack Bot Token in acme/api");
    expect(outputs[1]).toContain('"id": 4242');
    expect(outputs[2]).toContain("config.py");
    expect(outputs[3]).toContain("Slack Bot Token in acme/api");
    for (const out of outputs) {
      expect(out).not.toContain("PLANT-");
    }
  });
});
