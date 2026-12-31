/**
 * A credential never follows a redirect, in any connector.
 *
 * `shared/guarded-fetch.ts` is the policy. Looker and Tableau logged in through the SDK's
 * `fetchWithTimeout`, which follows a 3xx: a `307` on the login POST replayed the client secret
 * (Looker) or the personal access token (Tableau) at whatever origin `Location` named. Bigeye,
 * Power BI, Workday, Monte Carlo and Flux sent credentialed requests the same way.
 *
 * Two layers: each of those connectors is run against a server that answers every request with a
 * redirect to another origin, and a scan keeps a direct `fetchWithTimeout(` call out of every
 * connector that is not listed here with its reason.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { registerAzureDevopsTools } from "../connectors/azure-devops/src/tools.ts";
import { registerBigeyeTools } from "../connectors/bigeye/src/server.ts";
import { registerFluxTools } from "../connectors/flux/src/server.ts";
import { registerLookerTools } from "../connectors/looker/src/server.ts";
import { registerMonteCarloTools } from "../connectors/monte-carlo/src/server.ts";
import { registerPowerBiTools } from "../connectors/powerbi/src/server.ts";
import { registerTableauTools } from "../connectors/tableau/src/server.ts";
import { registerWorkdayTools } from "../connectors/workday/src/server.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../shared/connector-mode.ts";
import {
  type ConnectorRegistrar,
  captureTools,
  type FetchStub,
  stubFetch,
  withEnv,
} from "./connector-tool-harness.ts";

const EVIL = "https://evil.example/steal";

let http: FetchStub | undefined;

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

interface Case {
  readonly connector: string;
  readonly register: ConnectorRegistrar;
  readonly env: Record<string, string>;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  /** The refusal the first credentialed request must end in. */
  readonly refusal: RegExp;
}

const READ_POST =
  /answered a POST with a redirect \(307\); refused \(a read: nothing was written\)/;
const OTHER_ORIGIN = /redirected to another origin; refused/;

const CASES: readonly Case[] = [
  {
    connector: "looker",
    register: registerLookerTools,
    env: {
      LOOKER_BASE_URL: "https://looker.example.com",
      LOOKER_CLIENT_ID: "id",
      LOOKER_CLIENT_SECRET: "secret-value",
    },
    tool: "looker_list",
    args: {},
    refusal: READ_POST,
  },
  {
    connector: "tableau",
    register: registerTableauTools,
    env: {
      TABLEAU_URL: "https://tableau.example.com",
      TABLEAU_PAT_NAME: "pat",
      TABLEAU_PAT_SECRET: "secret-value",
    },
    tool: "tableau_list",
    args: {},
    refusal: READ_POST,
  },
  {
    connector: "bigeye",
    register: registerBigeyeTools,
    env: { BIGEYE_BASE_URL: "https://bigeye.example.com", BIGEYE_API_KEY: "secret-value" },
    tool: "bigeye_list",
    args: {},
    refusal: READ_POST,
  },
  {
    connector: "powerbi",
    register: registerPowerBiTools,
    env: {
      POWERBI_TENANT_ID: "tenant",
      POWERBI_CLIENT_ID: "id",
      POWERBI_CLIENT_SECRET: "secret-value",
    },
    tool: "powerbi_list",
    args: {},
    refusal: READ_POST,
  },
  {
    connector: "workday",
    register: registerWorkdayTools,
    env: {
      WORKDAY_TENANT_HOST: "https://workday.example.com",
      WORKDAY_TENANT: "acme",
      WORKDAY_ACCESS_TOKEN: "secret-value",
    },
    tool: "workday_list",
    args: {},
    refusal: OTHER_ORIGIN,
  },
  {
    connector: "monte-carlo",
    register: registerMonteCarloTools,
    env: { MONTECARLO_API_ID: "id", MONTECARLO_API_TOKEN: "secret-value" },
    tool: "montecarlo_list",
    args: {},
    refusal: READ_POST,
  },
];

describe("a credentialed request is never replayed at another origin", () => {
  for (const c of CASES) {
    it(`${c.connector}: a 307 to another origin is refused`, async () => {
      const stub = stubFetch({ status: 307, headers: { Location: EVIL } });
      http = stub;
      const tools = captureTools(c.register);
      await withEnv(c.env, async () => {
        await expect(tools.call(c.tool, c.args)).rejects.toThrow(c.refusal);
      });
      // One request, asked for by hand: the runtime was never free to follow the redirect.
      expect(stub.calls).toHaveLength(1);
      expect(stub.calls[0]?.redirect).toBe("manual");
      expect(stub.calls.some((r) => new URL(r.url).host === "evil.example")).toBe(false);
    });
  }

  it("flux: a 307 on the reconcile PATCH is refused as a write", async () => {
    const stub = stubFetch((req) =>
      req.method === "PATCH" ? { status: 307, headers: { Location: EVIL } } : "{}",
    );
    http = stub;
    const tools = captureTools(registerFluxTools);
    await withEnv({ FLUX_API_URL: "https://flux.example.com", FLUX_TOKEN: "secret-value" }, () =>
      expect(
        tools.call("flux_kustomization_reconcile", { namespace: "flux-system", name: "a" }),
      ).rejects.toThrow(/answered a PATCH with a redirect \(307\); the write may or may not/),
    );
    const patches = stub.calls.filter((r) => r.method === "PATCH");
    expect(patches).toHaveLength(1);
    expect(patches[0]?.redirect).toBe("manual");
  });

  it("azure-devops: a read follows no redirect, not even on the same host", async () => {
    const stub = stubFetch({ status: 302, headers: { Location: "/contoso/elsewhere" } });
    http = stub;
    const tools = captureTools(registerAzureDevopsTools);
    await withEnv({ AZURE_DEVOPS_ORG: "contoso", AZURE_DEVOPS_TOKEN: "secret-value" }, () =>
      expect(tools.call("azure_devops_ticket_get", { ticketId: 6 })).rejects.toThrow(
        /answered with a redirect \(302\); refused/,
      ),
    );
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.redirect).toBe("manual");
  });

  it("looker: a same-origin redirect on a read is still followed", async () => {
    const base = "https://looker.example.com";
    const stub = stubFetch((req) => {
      if (req.url === `${base}/api/4.0/login`) return '{"access_token":"t"}';
      if (req.url === `${base}/api/4.0/dashboards?limit=50&offset=0`) {
        return { status: 302, headers: { Location: "/api/4.0/dashboards-moved" } };
      }
      return req.url === `${base}/api/4.0/dashboards-moved` ? '[{"id":"1"}]' : undefined;
    });
    http = stub;
    const tools = captureTools(registerLookerTools);
    await withEnv(
      { LOOKER_BASE_URL: base, LOOKER_CLIENT_ID: "id", LOOKER_CLIENT_SECRET: "s" },
      async () => {
        const out = (await tools.callJson("looker_list", { limit: 50 })) as { items: unknown[] };
        expect(out.items).toEqual([{ id: "1" }]);
      },
    );
  });
});

/**
 * Connector files that may call the SDK's `fetchWithTimeout` themselves: why the redirect policy
 * still holds there, and the text in the file that shows it. Every other credentialed request
 * goes through `guardedFetch`. Bound: an aliased import (`fetchWithTimeout as f`) is not seen.
 */
const DIRECT_CALL_ALLOWED: Readonly<Record<string, { reason: string; evidence: string }>> = {
  "connectors/azure-devops/src/client.ts": {
    reason: "the transport handed to the guarded sender, which turns every redirect into a refusal",
    evidence: "{ fetch: transport }",
  },
  "connectors/cloudhealth/src/client.ts": {
    reason: "the transport handed to the guarded GraphQL sender",
    evidence: "fetch ?? ((url, init) => fetchWithTimeout(url, init, ms))",
  },
  "connectors/datadog/src/client.ts": {
    reason: "the transport handed to the guarded JSON client",
    evidence: "fetch: fetch ?? ((url, init) => fetchWithTimeout(url, init, ms))",
  },
  "connectors/monday/src/client.ts": {
    reason: "the transport handed to the guarded sender, which marks a request with no reply",
    evidence: "{ fetch: transport, read }",
  },
  "connectors/vantage/src/tools/rest.ts": {
    reason: "the transport handed to the guarded JSON client",
    evidence: "fetch: vantageFetch(deps)",
  },
  "connectors/jenkins/src/jenkins-api.ts": {
    reason: "sent with a manual redirect, the Location checked by hand",
    evidence: 'fetchWithTimeout(url, { method: "POST", headers, redirect: "manual" }',
  },
  "connectors/github-actions/src/tools/runs.ts": {
    reason: "sent with a manual redirect, then the signed log address without the credential",
    evidence: 'redirect: "manual"',
  },
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules" && entry.name !== "test") out.push(...sourceFiles(path));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
}

describe("no connector calls fetchWithTimeout itself", () => {
  const root = join(import.meta.dir, "..");
  const callers = sourceFiles(join(root, "connectors"))
    .filter((file) => /\bfetchWithTimeout\(/.test(readFileSync(file, "utf8")))
    .map((file) => relative(root, file).replaceAll("\\", "/"))
    .sort();

  it("except the listed ones, each with its reason", () => {
    expect(callers).toEqual(Object.keys(DIRECT_CALL_ALLOWED).sort());
  });

  it("and each listed caller still shows why it is allowed", () => {
    for (const [file, { reason, evidence }] of Object.entries(DIRECT_CALL_ALLOWED)) {
      const holds = readFileSync(join(root, file), "utf8").includes(evidence);
      expect({ file, reason, holds }).toEqual({ file, reason, holds: true });
    }
  });
});
