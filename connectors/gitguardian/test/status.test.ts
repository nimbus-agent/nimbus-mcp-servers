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
import { GitguardianHttpError, postObject } from "../src/client.ts";
import { registerGitguardianTools } from "../src/tools.ts";
import { plantedIncident } from "./fixtures.ts";

const API = "https://api.gitguardian.com/v1";
const BASE = `${API}/incidents/secrets/4242`;
const MARKER = "PLANTED-ERROR-BODY-7c1e";

let http: FetchStub | undefined;

function serve(reply: StubReply | ((req: RecordedRequest) => StubReply | undefined)): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

const configured = <T>(fn: () => Promise<T>, extra: Record<string, string | undefined> = {}) =>
  withEnv({ GITGUARDIAN_API_KEY: "gg_test_key", GITGUARDIAN_API_URL: undefined, ...extra }, fn);

async function errorOf(p: Promise<unknown>): Promise<Error> {
  const e = await p.catch((x: unknown) => x);
  expect(e).toBeInstanceOf(Error);
  return e as Error;
}

const incidentAfter = plantedIncident({ status: "RESOLVED", secret_revoked: true });

beforeEach(() => {
  resetConnectorModeForTests();
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

describe("postObject", () => {
  it("sends a JSON body with its Content-Type", async () => {
    const stub = serve(JSON.stringify({ ok: 1 }));
    await configured(async () => {
      expect(await postObject("/x", { a: 1 })).toEqual({ ok: 1 });
    });
    expect(stub.only.method).toBe("POST");
    expect(stub.only.url).toBe(`${API}/x`);
    expect(stub.only.headers["content-type"]).toBe("application/json");
    expect(stub.only.headers["authorization"]).toBe("Token gg_test_key");
    expect(stub.only.body).toBe('{"a":1}');
  });

  it("sends no body and no Content-Type for null", async () => {
    const stub = serve(JSON.stringify({}));
    await configured(async () => {
      await postObject("/x", null);
    });
    expect(stub.only.body).toBeUndefined();
    expect(Object.keys(stub.only.headers)).not.toContain("content-type");
  });

  it("throws a typed error with the status, cancelling the body unread", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new TextEncoder().encode(MARKER));
      },
      cancel() {
        cancelled = true;
      },
    });
    const original = globalThis.fetch;
    globalThis.fetch = (() =>
      Promise.resolve(new Response(body, { status: 500 }))) as unknown as typeof fetch;
    try {
      await configured(async () => {
        const e = await errorOf(postObject("/x", null));
        expect(e).toBeInstanceOf(GitguardianHttpError);
        expect((e as GitguardianHttpError).status).toBe(500);
        expect(e.message).toBe("GitGuardian 500");
      });
    } finally {
      globalThis.fetch = original;
    }
    expect(cancelled).toBe(true);
  });

  it("calls a 2xx that is not a plain object malformed, without quoting it", async () => {
    for (const body of [MARKER, "null", "[]", `["${MARKER}"]`]) {
      serve(body);
      await configured(async () => {
        const e = await errorOf(postObject("/x", null));
        expect(e.message).toBe("GitGuardian: malformed response");
      });
    }
  });
});

describe("gitguardian_incident_set_status (gateway mode)", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerGitguardianTools);
  });
  const call = (args: Record<string, unknown>) =>
    tools.call("gitguardian_incident_set_status", { id: 4242, ...args });

  it("registers as a write tool that says reopen lands wherever GitGuardian decides", () => {
    const d = tools.get("gitguardian_incident_set_status").description;
    expect(d).toMatch(/TRIGGERED or ASSIGNED/);
    expect(d).toMatch(/incidents:write/);
    expect(d).toMatch(/incidents:read|read-only/);
  });

  it("resolves with the exact body and returns the shaped incident", async () => {
    const stub = serve(JSON.stringify(incidentAfter));
    let out: unknown;
    await configured(async () => {
      out = await tools.callJson("gitguardian_incident_set_status", {
        id: 4242,
        status: "RESOLVED",
        secret_revoked: true,
      });
    });
    expect(stub.only.method).toBe("POST");
    expect(stub.only.url).toBe(`${BASE}/resolve`);
    expect(stub.only.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(stub.only.body ?? "")).toEqual({ secret_revoked: true });
    expect(out).toMatchObject({
      ok: true,
      note: "none",
      incident: { id: 4242, status: "RESOLVED", secret_revoked: true },
    });
    const text = JSON.stringify(out);
    expect(text).not.toContain("PLANT-");
    expect(Object.keys((out as { incident: object }).incident)).not.toContain("secret_hash");
  });

  it("resolves with secret_revoked false", async () => {
    const stub = serve(JSON.stringify(incidentAfter));
    await configured(async () => {
      await call({ status: "RESOLVED", secret_revoked: false });
    });
    expect(JSON.parse(stub.only.body ?? "")).toEqual({ secret_revoked: false });
  });

  it("ignores with the exact body", async () => {
    const stub = serve(JSON.stringify(plantedIncident({ status: "IGNORED" })));
    await configured(async () => {
      await call({ status: "IGNORED", ignore_reason: "test_credential" });
    });
    expect(stub.only.url).toBe(`${BASE}/ignore`);
    expect(JSON.parse(stub.only.body ?? "")).toEqual({ ignore_reason: "test_credential" });
  });

  it("reopens for TRIGGERED and for ASSIGNED with no body and no Content-Type", async () => {
    for (const status of ["TRIGGERED", "ASSIGNED"]) {
      const stub = serve(JSON.stringify(plantedIncident({ status: "ASSIGNED" })));
      let out: unknown;
      await configured(async () => {
        out = await tools.callJson("gitguardian_incident_set_status", { id: 4242, status });
      });
      expect(stub.only.url).toBe(`${BASE}/reopen`);
      expect(stub.only.body).toBeUndefined();
      expect(Object.keys(stub.only.headers)).not.toContain("content-type");
      expect(out).toMatchObject({ incident: { status: "ASSIGNED" } });
    }
  });

  it("posts the note after the status call, as { comment }", async () => {
    const stub = serve((req) =>
      req.url.endsWith("/notes") ? JSON.stringify({ id: 1 }) : JSON.stringify(incidentAfter),
    );
    let out: unknown;
    await configured(async () => {
      out = await tools.callJson("gitguardian_incident_set_status", {
        id: 4242,
        status: "RESOLVED",
        secret_revoked: true,
        note: "rotated",
      });
    });
    expect(stub.calls.map((c) => c.url)).toEqual([`${BASE}/resolve`, `${BASE}/notes`]);
    expect(JSON.parse(stub.calls[1]?.body ?? "")).toEqual({ comment: "rotated" });
    expect(out).toMatchObject({ ok: true, note: "added" });
  });

  it("reports a note that failed with an HTTP status, and keeps the change", async () => {
    serve((req) =>
      req.url.endsWith("/notes")
        ? { status: 400, body: `{"detail":"${MARKER}"}` }
        : JSON.stringify(incidentAfter),
    );
    await configured(async () => {
      const out = await tools.callJson("gitguardian_incident_set_status", {
        id: 4242,
        status: "RESOLVED",
        secret_revoked: true,
        note: "n",
      });
      expect(out).toMatchObject({
        ok: true,
        note: "failed: 400",
        incident: { status: "RESOLVED" },
      });
      expect(JSON.stringify(out)).not.toContain(MARKER);
    });
  });

  it("reports a note that failed on the network, a redirect or a malformed answer", async () => {
    const replies: StubReply[] = [
      { status: 307, headers: { Location: "https://evil.test/steal" } },
      "[]",
      "not json",
    ];
    for (const bad of replies) {
      const stub = serve((req) =>
        req.url.endsWith("/notes") ? bad : JSON.stringify(incidentAfter),
      );
      await configured(async () => {
        const out = await tools.callJson("gitguardian_incident_set_status", {
          id: 4242,
          status: "RESOLVED",
          secret_revoked: true,
          note: "n",
        });
        expect(out).toMatchObject({ ok: true, note: "failed: request" });
      });
      expect(stub.calls.every((c) => !c.url.includes("evil.test"))).toBe(true);
    }
  });

  it("reports a note that failed on a network error", async () => {
    serve((req) => {
      if (req.url.endsWith("/notes")) throw new Error("socket hang up");
      return JSON.stringify(incidentAfter);
    });
    await configured(async () => {
      expect(
        await tools.callJson("gitguardian_incident_set_status", {
          id: 4242,
          status: "RESOLVED",
          secret_revoked: true,
          note: "n",
        }),
      ).toMatchObject({ ok: true, note: "failed: request" });
    });
  });

  it("drops every secret-bearing field from the result", async () => {
    serve(JSON.stringify(plantedIncident({ status: "RESOLVED" })));
    let text = "";
    await configured(async () => {
      text = JSON.stringify(
        await tools.callJson("gitguardian_incident_set_status", {
          id: 4242,
          status: "RESOLVED",
          secret_revoked: true,
        }),
      );
    });
    expect(text).not.toContain("PLANT");
    for (const key of [
      "secret_hash",
      "hmsl_hash",
      "secret_id",
      "share_url",
      "matches",
      "occurrences",
    ]) {
      expect(text).not.toContain(`"${key}"`);
    }
  });

  it("says a malformed 2xx status answer may have been applied; a GET stays plain", async () => {
    for (const [status, reply] of [
      ["TRIGGERED", MARKER],
      ["RESOLVED", "[]"],
      ["IGNORED", "null"],
    ] as const) {
      serve(reply);
      await configured(async () => {
        const args =
          status === "RESOLVED"
            ? { status, secret_revoked: true }
            : status === "IGNORED"
              ? { status, ignore_reason: "invalid" }
              : { status };
        const e = await errorOf(call(args));
        expect(e.message).toBe(
          "GitGuardian: malformed response (the change may have been applied)",
        );
      });
    }
    serve(MARKER);
    await configured(async () => {
      const e = await errorOf(tools.call("gitguardian_get", { id: 4242 }));
      expect(e.message).toBe("GitGuardian: malformed response");
    });
  });

  it("does not post the note when the status call fails", async () => {
    const stub = serve({ status: 409, body: MARKER });
    await configured(async () => {
      await expect(call({ status: "RESOLVED", secret_revoked: true, note: "n" })).rejects.toThrow();
    });
    expect(stub.calls).toHaveLength(1);
  });

  it("says what a 409 and a 403 mean, without quoting the body", async () => {
    serve({ status: 409, body: MARKER });
    await configured(async () => {
      const e = await errorOf(call({ status: "TRIGGERED" }));
      expect(e).toBeInstanceOf(GitguardianHttpError);
      expect((e as GitguardianHttpError).status).toBe(409);
      expect(e.message).toBe("GitGuardian 409: incident is not in a state that allows this");
    });
    serve({ status: 403, body: MARKER });
    await configured(async () => {
      const e = await errorOf(call({ status: "TRIGGERED" }));
      expect(e.message).toBe("GitGuardian 403: the API key needs the incidents:write scope");
    });
    serve({ status: 400, body: MARKER });
    await configured(async () => {
      expect((await errorOf(call({ status: "TRIGGERED" }))).message).toBe("GitGuardian 400");
    });
  });

  it("does not quote a planted error body of the notes call either", async () => {
    serve((req) =>
      req.url.endsWith("/notes") ? { status: 500, body: MARKER } : JSON.stringify(incidentAfter),
    );
    await configured(async () => {
      const out = await tools.call("gitguardian_incident_set_status", {
        id: 4242,
        status: "RESOLVED",
        secret_revoked: true,
        note: "n",
      });
      expect(out.content[0]?.text).not.toContain(MARKER);
    });
  });

  it("refuses every invalid combination with a specific message and no request", async () => {
    const stub = serve(JSON.stringify(incidentAfter));
    const cases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
      [{ status: "RESOLVED" }, "secret_revoked is required with status RESOLVED"],
      [
        { status: "IGNORED", secret_revoked: true, ignore_reason: "low_risk" },
        "secret_revoked is only allowed with status RESOLVED",
      ],
      [{ status: "TRIGGERED", secret_revoked: false }, "secret_revoked is only allowed"],
      [{ status: "IGNORED" }, "ignore_reason is required with status IGNORED"],
      [
        { status: "RESOLVED", secret_revoked: true, ignore_reason: "invalid" },
        "ignore_reason is only allowed with status IGNORED",
      ],
      [{ status: "ASSIGNED", ignore_reason: "invalid" }, "ignore_reason is only allowed"],
    ];
    await configured(async () => {
      for (const [args, message] of cases) {
        await expect(call(args)).rejects.toThrow(message);
      }
    });
    expect(stub.calls).toEqual([]);
  });

  it("bounds the note: 0 and 10001 refused, 10000 accepted", async () => {
    const stub = serve((req) =>
      req.url.endsWith("/notes") ? JSON.stringify({}) : JSON.stringify(incidentAfter),
    );
    await configured(async () => {
      await expect(call({ status: "TRIGGERED", note: "" })).rejects.toThrow(/"note"/);
      await expect(call({ status: "TRIGGERED", note: "x".repeat(10001) })).rejects.toThrow(
        /"note"/,
      );
      await call({ status: "TRIGGERED", note: "x".repeat(10000) });
    });
    expect(stub.calls).toHaveLength(2);
  });

  it("refuses an http, non-loopback base before any request", async () => {
    const stub = serve(JSON.stringify(incidentAfter));
    await configured(
      async () => {
        await expect(call({ status: "TRIGGERED" })).rejects.toThrow(/https/);
      },
      { GITGUARDIAN_API_URL: "http://gg.internal.example/v1" },
    );
    expect(stub.calls).toEqual([]);
  });

  it("refuses a 3xx to the status POST and never follows it", async () => {
    const stub = serve({ status: 307, headers: { Location: "https://evil.test/steal" } });
    await configured(async () => {
      await expect(call({ status: "TRIGGERED" })).rejects.toThrow(/redirect/i);
    });
    expect(stub.calls).toHaveLength(1);
  });
});
