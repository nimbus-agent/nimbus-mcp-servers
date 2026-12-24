import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  stubFetch,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { GRAFANA_TOOL_NAMES, registerGrafanaTools } from "../src/tools.ts";

const BASE = "https://grafana.example.com";

let tools: CapturedTools;
let http: FetchStub | undefined;

function serve(reply: Parameters<typeof stubFetch>[0]): FetchStub {
  http?.restore();
  http = stubFetch(reply);
  return http;
}

function configured(fn: () => Promise<void>): Promise<void> {
  return withEnv({ GRAFANA_URL: `${BASE}/`, GRAFANA_API_TOKEN: "glsa_token" }, fn);
}

beforeEach(() => {
  tools = captureTools(registerGrafanaTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
});

describe("grafana tools", () => {
  it("registers exactly GRAFANA_TOOL_NAMES, in order", () => {
    expect(tools.registrationOrder()).toEqual([...GRAFANA_TOOL_NAMES]);
  });

  it("alert_list reads the Ruler rules with a bearer token", async () => {
    const stub = serve('{"folder":[{"name":"cpu"}]}');
    await configured(async () => {
      expect(await tools.callJson("grafana_alert_list", {})).toEqual({
        folder: [{ name: "cpu" }],
      });
    });
    expect(stub.only.url).toBe(`${BASE}/api/ruler/grafana/api/v1/rules`);
    expect(stub.only.headers["authorization"]).toBe("Bearer glsa_token");
  });

  it("dashboard_list searches dashboards, with an empty query when none is given", async () => {
    const stub = serve("[]");
    await configured(async () => {
      await tools.call("grafana_dashboard_list", {});
      await tools.call("grafana_dashboard_list", { query: "api latency" });
    });
    expect(stub.calls.map((c) => c.url)).toEqual([
      `${BASE}/api/search?type=dash-db&query=`,
      `${BASE}/api/search?type=dash-db&query=api%20latency`,
    ]);
  });

  it("drops only ONE trailing slash from GRAFANA_URL", async () => {
    const stub = serve("[]");
    await withEnv({ GRAFANA_URL: `${BASE}/sub//`, GRAFANA_API_TOKEN: "t" }, async () => {
      await tools.call("grafana_alert_list", {});
    });
    expect(stub.only.url).toBe(`${BASE}/sub//api/ruler/grafana/api/v1/rules`);
  });

  it("refuses a redirect to another origin, so the token never leaves GRAFANA_URL's host", async () => {
    const stub = serve((req) =>
      req.url === `${BASE}/api/search?type=dash-db&query=`
        ? { status: 302, headers: { location: "https://elsewhere.example/api/search" } }
        : '{"stolen":true}',
    );
    await configured(async () => {
      await expect(tools.call("grafana_dashboard_list", {})).rejects.toThrow(
        "Grafana redirected to another origin; refused",
      );
    });
    expect(stub.calls.map((c) => c.url)).toEqual([`${BASE}/api/search?type=dash-db&query=`]);
    // Each hop is asked for by hand: the runtime never follows a Location on its own.
    expect(stub.calls[0]?.redirect).toBe("manual");
  });

  it("still follows a same-origin redirect", async () => {
    const stub = serve((req) =>
      req.url === `${BASE}/api/ruler/grafana/api/v1/rules`
        ? { status: 301, headers: { location: `${BASE}/grafana/api/ruler/grafana/api/v1/rules` } }
        : '{"ok":1}',
    );
    await configured(async () => {
      expect(await tools.callJson("grafana_alert_list", {})).toEqual({ ok: 1 });
    });
    expect(stub.calls).toHaveLength(2);
    expect(stub.calls[1]?.headers["authorization"]).toBe("Bearer glsa_token");
  });

  it("returns a non-JSON answer as raw text rather than failing to parse it", async () => {
    serve("rules: none");
    await configured(async () => {
      expect(await tools.callJson("grafana_alert_list", {})).toEqual({ raw: "rules: none" });
    });
  });

  it("says an HTML page with status 200 is not Grafana's answer, and repeats none of it", async () => {
    // What an expired SSO session or a proxy answers. It used to come back as `{ raw: "<html>…" }`.
    for (const page of [
      "<html><body>Sign in to continue</body></html>",
      '\n<!DOCTYPE html>\n<html lang="en"><title>Sign in</title></html>',
    ]) {
      serve(page);
      await configured(async () => {
        const failure = await tools.call("grafana_dashboard_list", {}).then(
          () => undefined,
          (err: unknown) => err,
        );
        const message = (failure as Error).message;
        expect(message).toBe(
          "Grafana answered with an HTML page where JSON was expected. That is usually a sign-in " +
            "or proxy page: check the address, and that the credential is still valid.",
        );
        expect(message).not.toContain("Sign in");
      });
    }
  });

  it("refuses without GRAFANA_URL, before any request, and quotes an API failure", async () => {
    const stub = serve("[]");
    await withEnv({ GRAFANA_URL: undefined, GRAFANA_API_TOKEN: "t" }, async () => {
      await expect(tools.call("grafana_alert_list", {})).rejects.toThrow("GRAFANA_URL is not set");
    });
    expect(stub.calls).toEqual([]);

    serve({ status: 401, body: '{"message":"invalid API key"}' });
    await configured(async () => {
      await expect(tools.call("grafana_dashboard_list", {})).rejects.toThrow(
        'Grafana 401: {"message":"invalid API key"}',
      );
    });
  });
});
