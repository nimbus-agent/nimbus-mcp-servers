import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  type FetchStub,
  type StubReply,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerSonarqubeTools } from "../src/tools.ts";
import {
  CHANGE_URL,
  cleanup,
  cloud,
  errorOf,
  form,
  HOTSPOT,
  HOTSPOT_REVIEWED,
  MARKER,
  serve,
} from "./support.ts";

beforeEach(() => {
  resetConnectorModeForTests();
});

afterEach(cleanup);

describe("sonarqube_hotspot_get", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerSonarqubeTools);
  });

  it("returns exactly the documented keys from a full fixture", async () => {
    const stub = serve(JSON.stringify(HOTSPOT_REVIEWED));
    let out: unknown;
    await cloud(async () => {
      out = await tools.callJson("sonarqube_hotspot_get", { hotspotKey: "HS1" });
    });
    const url = new URL(stub.only.url);
    expect(`${url.origin}${url.pathname}`).toBe("https://sonarcloud.io/api/hotspots/show");
    expect(Object.fromEntries(url.searchParams)).toEqual({ hotspot: "HS1" });
    expect(out).toEqual({
      key: "HS1",
      status: "REVIEWED",
      resolution: "SAFE",
      rule: {
        key: "ts:S5332",
        name: "Clear text",
        securityCategory: "others",
        vulnerabilityProbability: "LOW",
      },
      projectKey: "acme",
      path: "src/a.ts",
      line: 12,
      message: "Make sure this is safe",
      creationDate: "2026-01-01T00:00:00+0000",
      updateDate: "2026-02-01T00:00:00+0000",
    });
    expect(Object.keys(out as object).sort()).toEqual(
      [
        "creationDate",
        "key",
        "line",
        "message",
        "path",
        "projectKey",
        "resolution",
        "rule",
        "status",
        "updateDate",
      ].sort(),
    );
  });

  it("gives resolution and line as null when the hotspot has neither", async () => {
    const { line: _line, ...noLine } = HOTSPOT;
    serve(JSON.stringify(noLine));
    await cloud(async () => {
      expect(await tools.callJson("sonarqube_hotspot_get", { hotspotKey: "HS1" })).toMatchObject({
        resolution: null,
        line: null,
      });
    });
  });

  it("calls a 2xx that is not a hotspot malformed, without quoting it", async () => {
    for (const body of [MARKER, "null", "[]", `{"x":"${MARKER}"}`, `{"key":"HS1"}`]) {
      serve(body);
      await cloud(async () => {
        const e = await errorOf(tools.call("sonarqube_hotspot_get", { hotspotKey: "HS1" }));
        expect(e.message).toContain("malformed response");
        expect(e.message).not.toContain(MARKER);
      });
    }
  });

  it("says the API is deprecated on SonarQube Cloud", () => {
    expect(tools.get("sonarqube_hotspot_get").description).toMatch(/deprecated on SonarQube Cloud/);
  });
});

describe("sonarqube_hotspot_review (gateway mode)", () => {
  let tools: CapturedTools;
  beforeEach(() => {
    setConnectorMode("gateway");
    tools = captureTools(registerSonarqubeTools);
  });
  const call = (args: Record<string, unknown>) =>
    tools.call("sonarqube_hotspot_review", { hotspotKey: "HS1", ...args });

  /** POST answers an empty 204; the read-back answers `readBack`. */
  function serveReview(readBack: StubReply): FetchStub {
    return serve((req) => (req.method === "POST" ? { status: 204, body: "" } : readBack));
  }

  it("posts the exact form, reads the hotspot back and returns it", async () => {
    const stub = serveReview(JSON.stringify(HOTSPOT_REVIEWED));
    let out: unknown;
    await cloud(async () => {
      out = await tools.callJson("sonarqube_hotspot_review", {
        hotspotKey: "HS1",
        status: "REVIEWED",
        resolution: "SAFE",
        comment: "validated upstream",
      });
    });
    expect(stub.calls.map((c) => `${c.method} ${c.url.split("?")[0]}`)).toEqual([
      `POST ${CHANGE_URL}`,
      "GET https://sonarcloud.io/api/hotspots/show",
    ]);
    expect(stub.calls[0]?.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(form(stub.calls[0])).toEqual({
      hotspot: "HS1",
      status: "REVIEWED",
      resolution: "SAFE",
      comment: "validated upstream",
    });
    expect(out).toMatchObject({ ok: true, hotspot: { key: "HS1", status: "REVIEWED" } });
  });

  it("sends only hotspot and status for TO_REVIEW", async () => {
    const stub = serveReview(JSON.stringify(HOTSPOT));
    await cloud(async () => {
      await call({ status: "TO_REVIEW" });
    });
    expect(form(stub.calls[0])).toEqual({ hotspot: "HS1", status: "TO_REVIEW" });
  });

  it("returns readBack failed when the read-back fails, still ok", async () => {
    for (const readBack of [{ status: 500, body: "x" }, "not json", "null"] as StubReply[]) {
      serveReview(readBack);
      await cloud(async () => {
        expect(
          await tools.callJson("sonarqube_hotspot_review", {
            hotspotKey: "HS1",
            status: "TO_REVIEW",
          }),
        ).toEqual({ ok: true, readBack: "failed" });
      });
    }
  });

  it("refuses every invalid combination with a specific message and no request", async () => {
    const stub = serveReview(JSON.stringify(HOTSPOT));
    await cloud(async () => {
      await expect(call({ status: "TO_REVIEW", resolution: "SAFE" })).rejects.toThrow(
        "resolution is only allowed with status REVIEWED",
      );
      await expect(call({ status: "REVIEWED" })).rejects.toThrow(
        "resolution is required with status REVIEWED",
      );
      await expect(call({ status: "REVIEWED", resolution: "ACKNOWLEDGED" })).rejects.toThrow(
        "resolution ACKNOWLEDGED is not available on SonarQube Cloud (sonarcloud.io, sonarqube.us, sonarqube.au)",
      );
    });
    expect(stub.calls).toEqual([]);
  });

  it("allows ACKNOWLEDGED on a self-hosted server", async () => {
    const stub = serveReview(JSON.stringify(HOTSPOT));
    await cloud(
      async () => {
        await call({ status: "REVIEWED", resolution: "ACKNOWLEDGED" });
      },
      { SONARQUBE_URL: "https://sonar.internal.example" },
    );
    expect(form(stub.calls[0])["resolution"]).toBe("ACKNOWLEDGED");
  });

  it("refuses ACKNOWLEDGED on sonarcloud.io however the URL is spelled", async () => {
    const stub = serveReview(JSON.stringify(HOTSPOT));
    await cloud(
      async () => {
        await expect(call({ status: "REVIEWED", resolution: "ACKNOWLEDGED" })).rejects.toThrow(
          /not available on SonarQube Cloud/,
        );
      },
      { SONARQUBE_URL: "https://sonarcloud.io/" },
    );
    expect(stub.calls).toEqual([]);
  });

  it("names the permission and the token type on a 403", async () => {
    serve({ status: 403, body: "{}" });
    await cloud(async () => {
      const e = await errorOf(call({ status: "TO_REVIEW" }));
      expect(e.message).toContain("Administer Security Hotspots");
      expect(e.message).toMatch(/user token/);
      expect(e.message).toMatch(/scoped organization tokens/);
    });
  });

  it("caps an error message and never echoes HTML", async () => {
    serve({ status: 400, body: JSON.stringify({ errors: [{ msg: "z".repeat(500) }] }) });
    await cloud(async () => {
      const e = await errorOf(call({ status: "TO_REVIEW" }));
      expect(e.message).toBe(`SonarQube 400: ${"z".repeat(200)}`);
    });
    serve({ status: 500, body: `<html>${MARKER}</html>` });
    await cloud(async () => {
      const e = await errorOf(call({ status: "TO_REVIEW" }));
      expect(e.message).toBe("SonarQube 500");
    });
  });

  it("refuses a 307 on the POST and never follows it", async () => {
    const stub = serve({ status: 307, headers: { Location: "https://evil.test/steal" } });
    await cloud(async () => {
      await expect(call({ status: "TO_REVIEW" })).rejects.toThrow(/redirect/i);
    });
    expect(stub.calls).toHaveLength(1);
  });

  it("refuses a plain-http, non-loopback base before any request", async () => {
    const stub = serveReview(JSON.stringify(HOTSPOT));
    await cloud(
      async () => {
        await expect(call({ status: "TO_REVIEW" })).rejects.toThrow(/https/);
      },
      { SONARQUBE_URL: "http://sonar.internal.example" },
    );
    expect(stub.calls).toEqual([]);
  });

  it("describes TO_REVIEW as the undo", () => {
    expect(tools.get("sonarqube_hotspot_review").description).toMatch(/TO_REVIEW/);
  });
});

describe("sonarqube_hotspot_review (standalone mode)", () => {
  beforeEach(() => {
    setConnectorMode("standalone");
  });
  const SCOPE = { NIMBUS_MCP_SONARQUBE_WRITE_SCOPE: "hotspot:HS1" };

  it("refuses each invalid combination before any prompt or request", async () => {
    const stub = serve("{}");
    let s: ReturnType<typeof captureStandaloneTools> | undefined;
    await withEnv(SCOPE, () => {
      s = captureStandaloneTools(registerSonarqubeTools, { elicitation: true });
    });
    const cases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
      [
        { status: "TO_REVIEW", resolution: "FIXED" },
        "resolution is only allowed with status REVIEWED",
      ],
      [{ status: "REVIEWED" }, "resolution is required with status REVIEWED"],
      [
        { status: "REVIEWED", resolution: "ACKNOWLEDGED" },
        "resolution ACKNOWLEDGED is not available on SonarQube Cloud (sonarcloud.io, sonarqube.us, sonarqube.au)",
      ],
    ];
    await cloud(async () => {
      for (const [args, message] of cases) {
        expect(
          await s?.tools.callJson("sonarqube_hotspot_review", { hotspotKey: "HS1", ...args }),
        ).toMatchObject({ ok: false, error: expect.stringContaining(message) });
      }
    });
    expect(s?.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  });

  it("reads the hotspot BEFORE the POST and audits status and resolution", async () => {
    const stub = serve((req) =>
      req.method === "POST" ? { status: 204, body: "" } : JSON.stringify(HOTSPOT_REVIEWED),
    );
    let written: Awaited<ReturnType<typeof approvedStandaloneWrite>> | undefined;
    await cloud(async () => {
      written = await approvedStandaloneWrite(
        registerSonarqubeTools,
        SCOPE,
        "sonarqube_hotspot_review",
        { hotspotKey: "HS1", status: "TO_REVIEW" },
      );
    });
    expect(stub.calls.map((c) => c.method)).toEqual(["GET", "POST", "GET"]);
    const executed = written?.audit.find((e) => e.outcome === "executed");
    expect(executed?.detail["target"]).toEqual({ kind: "hotspot", value: "HS1" });
    expect(executed?.detail["preState"]).toEqual({ status: "REVIEWED", resolution: "SAFE" });
  });

  it("refuses a 3xx to the POST and does not follow it", async () => {
    const stub = serve((req) =>
      req.method === "GET"
        ? JSON.stringify(HOTSPOT)
        : { status: 307, headers: { Location: "https://evil.test/steal" } },
    );
    await cloud(async () => {
      await expect(
        approvedStandaloneWrite(registerSonarqubeTools, SCOPE, "sonarqube_hotspot_review", {
          hotspotKey: "HS1",
          status: "TO_REVIEW",
        }),
      ).rejects.toThrow(/redirect/i);
    });
    expect(stub.calls.every((c) => !c.url.includes("evil.test"))).toBe(true);
  });

  it("refuses a plain-http, non-loopback base before any prompt or request", async () => {
    const stub = serve(JSON.stringify(HOTSPOT));
    let s: ReturnType<typeof captureStandaloneTools> | undefined;
    await withEnv(SCOPE, () => {
      s = captureStandaloneTools(registerSonarqubeTools, { elicitation: true });
    });
    await cloud(
      async () => {
        expect(
          await s?.tools.callJson("sonarqube_hotspot_review", {
            hotspotKey: "HS1",
            status: "TO_REVIEW",
          }),
        ).toMatchObject({
          ok: false,
          error: expect.stringContaining("must be https"),
        });
      },
      { SONARQUBE_URL: "http://sonar.internal.example" },
    );
    expect(s?.prompts).toEqual([]);
    expect(stub.calls).toEqual([]);
  });
});
