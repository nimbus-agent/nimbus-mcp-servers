import { afterEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  captureStandaloneTools,
  captureTools,
  refusalSaying,
  type StubReply,
  stubFetch,
  stubSpawn,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerAzureTools } from "../src/tools.ts";
import { ARM, armCalls, azure, SP, SUB, text, useAzureTools } from "./azure-harness.ts";

const { tools } = useAzureTools(() => setConnectorMode("gateway"));

const RG = { subscriptionId: SUB, resourceGroup: "rg-1" };
const POOL = { ...RG, clusterName: "aks", poolName: "np1" };
const GROUP = `${ARM}/subscriptions/${SUB}/resourceGroups/rg-1/providers`;
const SITES = `${GROUP}/Microsoft.Web/sites`;
const POOL_URL = `${GROUP}/Microsoft.ContainerService/managedClusters/aks/agentPools/np1?api-version=2026-10-01`;

const call = (name: string, args: Record<string, unknown>) => text(() => tools().call(name, args));

const reply = (status: number, body: unknown = {}): StubReply => ({
  status,
  body: JSON.stringify(body),
});

/** A site as ARM lists it, shaped on the reference's list sample. */
const site = (name: string, kind: string | undefined) => ({
  id: `/subscriptions/${SUB}/resourceGroups/rg-1/providers/Microsoft.Web/sites/${name}`,
  name,
  type: "Microsoft.Web/sites",
  location: "East US",
  ...(kind === undefined ? {} : { kind }),
  properties: {
    state: "Running",
    defaultHostName: `${name}.azurewebsites.net`,
    resourceGroup: "rg-1",
    serverFarmId: "/plans/p1",
    name: "not-the-name",
  },
});

/** The same site as `az webapp list` shows it: flattened, serverFarmId as appServicePlanId. */
const azSite = (name: string, kind: string) => ({
  id: `/subscriptions/${SUB}/resourceGroups/rg-1/providers/Microsoft.Web/sites/${name}`,
  name,
  type: "Microsoft.Web/sites",
  location: "East US",
  kind,
  state: "Running",
  defaultHostName: `${name}.azurewebsites.net`,
  resourceGroup: "rg-1",
  appServicePlanId: "/plans/p1",
});

const POOL_RECORD = {
  id: "/pool-id",
  name: "np1",
  type: "Microsoft.ContainerService/managedClusters/agentPools",
  systemData: { createdBy: "someone" },
  properties: {
    count: 3,
    vmSize: "Standard_D2s_v3",
    mode: "User",
    type: "VirtualMachineScaleSets",
    powerState: { code: "Running" },
    provisioningState: "Succeeded",
    currentOrchestratorVersion: "1.33.2",
    orchestratorVersion: "1.33",
    enableAutoScaling: false,
    nodeLabels: { team: "a" },
    status: {},
    eTag: "etag-1",
  },
};

/** The properties a scale to 5 sends for POOL_RECORD. */
const SENT = {
  count: 5,
  vmSize: "Standard_D2s_v3",
  mode: "User",
  type: "VirtualMachineScaleSets",
  powerState: { code: "Running" },
  orchestratorVersion: "1.33",
  enableAutoScaling: false,
  nodeLabels: { team: "a" },
};

const pool = (properties: Record<string, unknown>) => ({ ...POOL_RECORD, properties });

describe("azure tool listing", () => {
  // The gateway pins each tool's name, description and input schema by hash. These are the values
  // from before the move to ARM.
  const PINNED: Readonly<Record<string, string>> = {
    azure_app_service_list: "db0db8ded05e8817b86c60ddb8a43524228228ee7c5223296f8b4c5746e43cd2",
    azure_aks_node_pool_get: "f7793a66b5e7515106d5f114e3585ee4ce219277cd59834fe4966db4dba56389",
    azure_app_service_restart: "b40b3858c7dc21a817acd84bf4d3cc11fee606cdb9770bc5f1b837a565be79e0",
    azure_aks_node_pool_scale: "38513ab9d2a6a2e1f54ef134e95f4a25d35854016cadb794e2f18e168950cfa0",
  };

  for (const [name, pinned] of Object.entries(PINNED)) {
    it(`${name} keeps its name, description and input schema byte for byte`, () => {
      const tool = tools().get(name);
      const listed = JSON.stringify([
        name,
        tool.description,
        z.toJSONSchema(tool.schema as z.ZodType, { io: "input" }),
      ]);
      expect(createHash("sha256").update(listed).digest("hex")).toBe(pinned);
    });
  }
});

describe("azure_app_service_list", () => {
  it("lists the group's web apps in az's shape, without Function Apps or kindless sites", async () => {
    const stub = azure(() =>
      JSON.stringify({
        value: [
          site("web", "app,linux"),
          site("fn", "functionapp,linux"),
          site("fn2", "FunctionApp"),
          site("flow", "functionapp,workflowapp"),
          site("none", undefined),
          "junk",
        ],
      }),
    );
    const result = await withEnv(SP, () => tools().call("azure_app_service_list", RG));
    expect(result.content).toHaveLength(1);
    expect(JSON.parse(result.content[0]?.text ?? "")).toEqual([azSite("web", "app,linux")]);
    expect(armCalls(stub).map((c) => [c.method, c.url])).toEqual([
      ["GET", `${SITES}?api-version=2025-05-01`],
    ]);
  });

  it("follows each page's $skiptoken, never the link itself", async () => {
    const stub = azure((req) =>
      req.url.includes("skiptoken")
        ? JSON.stringify({ value: [site("b", "app")] })
        : JSON.stringify({
            value: [site("a", "app")],
            nextLink: "https://evil.example/next?$skipToken=t2",
          }),
    );
    expect(JSON.parse(await call("azure_app_service_list", RG))).toEqual([
      azSite("a", "app"),
      azSite("b", "app"),
    ]);
    expect(armCalls(stub).map((c) => c.url)).toEqual([
      `${SITES}?api-version=2025-05-01`,
      `${SITES}?api-version=2025-05-01&$skiptoken=t2`,
    ]);
  });

  const CUT: ReadonlyArray<readonly [string, (page: number) => string, number]> = [
    ["more than 10 pages", (page) => `${SITES}?$skiptoken=t${String(page)}`, 10],
    ["a repeated token", () => `${SITES}?$skiptoken=same`, 2],
    ["a next link with no token", () => `${SITES}?page=2`, 1],
  ];
  for (const [what, next, requests] of CUT) {
    it(`says in a second block that the list is cut, for ${what}`, async () => {
      let page = 0;
      const stub = azure(() => {
        page += 1;
        return JSON.stringify({ value: [], nextLink: next(page) });
      });
      const result = await withEnv(SP, () => tools().call("azure_app_service_list", RG));
      expect(JSON.parse(result.content[0]?.text ?? "")).toEqual([]);
      expect(result.content[1]?.text).toStartWith("The list is cut:");
      expect(armCalls(stub)).toHaveLength(requests);
    });
  }

  it("reports a 404, a throttle and an unreadable answer", async () => {
    azure(() => reply(404));
    expect(await call("azure_app_service_list", RG)).toBe(
      "no resource group rg-1 in that subscription",
    );
    azure(() => ({ status: 429, headers: { "retry-after": "7" } }));
    expect(await call("azure_app_service_list", RG)).toContain("try again in 7 seconds");
    azure(() => "{}");
    expect(await call("azure_app_service_list", RG)).toBe(
      "Azure returned no readable list of App Services",
    );
  });
});

describe("azure_app_service_restart", () => {
  const ARGS = { ...RG, name: "web" };

  for (const status of [200, 202]) {
    it(`POSTs the restart and accepts a ${String(status)}`, async () => {
      const stub = azure(() => ({ status, body: "" }));
      expect(JSON.parse(await call("azure_app_service_restart", ARGS))).toEqual({ ok: true });
      expect(armCalls(stub).map((c) => [c.method, c.url, c.body])).toEqual([
        ["POST", `${SITES}/web/restart?api-version=2025-05-01`, undefined],
      ]);
    });
  }

  it("says a restart that timed out or was redirected may have been applied", async () => {
    azure(() => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    expect(await call("azure_app_service_restart", ARGS)).toEndWith(
      "/web/restart: no answer in time; the change may have been applied, read it back before retrying",
    );
    azure(() => ({ status: 302, body: "", headers: { location: "/elsewhere" } }));
    expect(await call("azure_app_service_restart", ARGS)).toContain(
      "the change may or may not have been applied",
    );
  });

  it("passes on a 403 and a 409, and names a 404", async () => {
    azure(() => reply(403, { error: { code: "AuthorizationFailed" } }));
    expect(await call("azure_app_service_restart", ARGS)).toContain("403: ");
    azure(() => reply(409, { error: { code: "Conflict" } }));
    expect(await call("azure_app_service_restart", ARGS)).toContain('409: {"error"');
    azure(() => reply(404));
    expect(await call("azure_app_service_restart", ARGS)).toBe(
      "no App Service web in resource group rg-1",
    );
  });
});

describe("azure_aks_node_pool_get", () => {
  it("reads that pool and projects it to az's keys", async () => {
    const stub = azure(() => JSON.stringify(POOL_RECORD));
    expect(JSON.parse(await call("azure_aks_node_pool_get", POOL))).toEqual({
      count: 3,
      vmSize: "Standard_D2s_v3",
      mode: "User",
      powerState: "Running",
      provisioningState: "Succeeded",
      orchestratorVersion: "1.33",
      enableAutoScaling: false,
    });
    expect(armCalls(stub).map((c) => [c.method, c.url])).toEqual([["GET", POOL_URL]]);
  });

  it("is 'not found' for a 404 and for a reply that is no pool", async () => {
    azure(() => reply(404));
    expect(await call("azure_aks_node_pool_get", POOL)).toBe("no node pool np1 in cluster aks");
    azure(() => "null");
    expect(await call("azure_aks_node_pool_get", POOL)).toBe("node pool not found");
  });
});

describe("azure_aks_node_pool_scale", () => {
  const ARGS = { ...POOL, nodeCount: 5 };

  const scaling = (get: unknown, put: StubReply = reply(200)) =>
    azure((req) => (req.method === "GET" ? JSON.stringify(get) : put));

  it("PUTs the properties read, only the count changed, under the pool's eTag", async () => {
    const stub = scaling(POOL_RECORD, reply(201, { properties: { provisioningState: "Scaling" } }));
    expect(JSON.parse(await call("azure_aks_node_pool_scale", ARGS))).toEqual({
      ok: true,
      accepted: true,
      provisioningState: "Scaling",
    });
    const calls = armCalls(stub);
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", POOL_URL],
      ["PUT", POOL_URL],
    ]);
    expect(JSON.parse(calls[1]?.body ?? "")).toEqual({ properties: SENT });
    expect(calls[1]?.headers["if-match"]).toBe("etag-1");
  });

  it("sends no If-Match without an eTag, and a null state for an empty answer", async () => {
    const stub = scaling(pool({ count: 1 }), { status: 200, body: "" });
    expect(JSON.parse(await call("azure_aks_node_pool_scale", ARGS))).toEqual({
      ok: true,
      accepted: true,
      provisioningState: null,
    });
    expect(armCalls(stub)[1]?.headers["if-match"]).toBeUndefined();
  });

  it("sets the one manual size of a VirtualMachines pool, as az does", async () => {
    const manual = (count: number) => ({ scale: { manual: [{ size: "S", count }] } });
    const stub = scaling(pool({ type: "VirtualMachines", virtualMachinesProfile: manual(2) }));
    await call("azure_aks_node_pool_scale", ARGS);
    expect(JSON.parse(armCalls(stub)[1]?.body ?? "")).toEqual({
      properties: { type: "VirtualMachines", virtualMachinesProfile: manual(5) },
    });
  });

  const NOT_SENT: ReadonlyArray<readonly [string, unknown, string]> = [
    ["an empty body", null, "no readable node pool"],
    ["an array body", [], "no readable node pool"],
    ["no properties", { name: "np1" }, "no readable node pool"],
    ["odd properties", { properties: "x" }, "no readable node pool"],
    ["autoscaling on", pool({ count: 3, enableAutoScaling: true }), "autoscaling on"],
    [
      "a VirtualMachines pool of two sizes",
      pool({
        type: "VirtualMachines",
        virtualMachinesProfile: { scale: { manual: [{ count: 1 }, { count: 1 }] } },
      }),
      "exactly one manual size",
    ],
  ];
  for (const [what, get, message] of NOT_SENT) {
    it(`sends nothing for ${what}`, async () => {
      const stub = scaling(get);
      expect(await call("azure_aks_node_pool_scale", ARGS)).toContain(message);
      expect(armCalls(stub).map((c) => c.method)).toEqual(["GET"]);
    });
  }

  it("says what a 412, a 403, a 409, a 404 and a 429 mean", async () => {
    scaling(POOL_RECORD, reply(412));
    expect(await call("azure_aks_node_pool_scale", ARGS)).toBe(
      "the node pool np1 changed since it was read, so nothing was changed; try again",
    );
    for (const status of [403, 409]) {
      scaling(POOL_RECORD, reply(status, { error: { message: "why" } }));
      expect(await call("azure_aks_node_pool_scale", ARGS)).toContain(
        `${String(status)}: {"error":{"message":"why"}}`,
      );
    }
    scaling(POOL_RECORD, reply(404));
    expect(await call("azure_aks_node_pool_scale", ARGS)).toBe("no node pool np1 in cluster aks");
    scaling(POOL_RECORD, reply(429));
    expect(await call("azure_aks_node_pool_scale", ARGS)).toContain("try again later");
  });
});

/** Each tool with good arguments, and the values of them that are put in a path. */
const TOOLS: ReadonlyArray<readonly [string, Record<string, unknown>, readonly string[]]> = [
  ["azure_app_service_list", RG, ["subscriptionId", "resourceGroup"]],
  [
    "azure_app_service_restart",
    { ...RG, name: "web" },
    ["subscriptionId", "resourceGroup", "name"],
  ],
  ["azure_aks_node_pool_get", POOL, ["subscriptionId", "resourceGroup", "clusterName", "poolName"]],
  [
    "azure_aks_node_pool_scale",
    { ...POOL, nodeCount: 1 },
    ["subscriptionId", "resourceGroup", "clusterName", "poolName"],
  ],
];
const BAD = ["a/b", "..", ".", "a?b=1", "a#b", "a%2Fb", "a b", "a\\b"];

describe("azure refuses a value that would leave its path segment, before any request", () => {
  for (const [name, args, fields] of TOOLS) {
    it(name, async () => {
      const stub = azure(() => undefined);
      for (const field of fields) {
        for (const bad of BAD) {
          const message = await call(name, { ...args, [field]: bad });
          expect(message).toStartWith(`${field} must be `);
        }
      }
      expect(stub.calls).toEqual([]);
    });
  }

  it("still refuses in the schema a value az would have replaced by a file", async () => {
    const stub = azure(() => undefined);
    await expect(
      tools().call("azure_app_service_list", { ...RG, resourceGroup: "@-" }),
    ).rejects.toThrow(refusalSaying('must not start with "@"'));
    expect(stub.calls).toEqual([]);
  });
});

describe("standalone writes with a bad value", () => {
  /** Calls a write as a client that can be asked for consent, and that declines. */
  async function declined(name: string, args: Record<string, unknown>) {
    return withEnv({ ...SP, NIMBUS_MCP_AZURE_WRITE_SCOPE: "resource_group:rg-1" }, async () => {
      resetConnectorModeForTests();
      setConnectorMode("standalone");
      const standalone = captureStandaloneTools(registerAzureTools, {
        elicitation: true,
        answer: { action: "decline" },
      });
      const stub = azure(() => undefined);
      const text = await standalone.tools
        .call(name, args)
        .then((r) => r.content.map((c) => c.text).join(""))
        .catch((e: unknown) => String(e));
      expect(stub.calls).toEqual([]);
      return { text, prompts: standalone.prompts };
    });
  }

  for (const [name, good, bad] of [
    ["azure_app_service_restart", { ...RG, name: "web" }, { name: "../x" }],
    ["azure_aks_node_pool_scale", { ...POOL, nodeCount: 1 }, { clusterName: "a/b" }],
  ] as const) {
    it(`${name} asks nobody to approve it`, async () => {
      const refused = await declined(name, { ...good, ...bad });
      expect(refused.text).toContain("must be one Azure resource name");
      expect(refused.prompts).toEqual([]);
      // The same call with a good value does ask, so the empty list above means something.
      expect((await declined(name, good)).prompts).toHaveLength(1);
    });
  }
});

describe("how the four tools sign in", () => {
  let restore: Array<() => void> = [];
  afterEach(() => {
    for (const r of restore) r();
    restore = [];
  });

  const NONE = {
    AZURE_TENANT_ID: undefined,
    AZURE_CLIENT_ID: undefined,
    AZURE_CLIENT_SECRET: undefined,
  };

  it("one saved-app token serves them all, and no process is started", async () => {
    const spawn = stubSpawn();
    restore.push(() => spawn.restore());
    const stub = azure((req) =>
      req.url.includes("agentPools") ? JSON.stringify(POOL_RECORD) : '{"value":[]}',
    );
    await call("azure_app_service_list", RG);
    await call("azure_aks_node_pool_get", POOL);
    expect(
      stub.calls.filter((c) => new URL(c.url).host === "login.microsoftonline.com"),
    ).toHaveLength(1);
    expect(armCalls(stub).map((c) => c.headers["authorization"])).toEqual([
      "Bearer tok",
      "Bearer tok",
    ]);
    expect(spawn.calls).toEqual([]);
  });

  it("uses az login's token when no variable is set, with no caller value given to az", async () => {
    const spawn = stubSpawn({ stdout: '{"accessToken":"from-az"}' });
    const http = stubFetch({ body: '{"value":[]}' });
    restore.push(
      () => spawn.restore(),
      () => http.restore(),
    );
    await withEnv(NONE, () => captureTools(registerAzureTools).call("azure_app_service_list", RG));
    expect(http.only.headers["authorization"]).toBe("Bearer from-az");
    expect(spawn.calls[0]?.command.slice(0, 3)).toEqual(["az", "account", "get-access-token"]);
    expect(spawn.calls[0]?.command.join(" ")).not.toContain("rg-1");
  });

  it("names the missing variables, and no secret, when the app is only partly saved", async () => {
    const stub = azure(() => undefined);
    const message = await withEnv({ ...NONE, AZURE_CLIENT_SECRET: SP.AZURE_CLIENT_SECRET }, () =>
      captureTools(registerAzureTools)
        .call("azure_app_service_list", RG)
        .then(() => "")
        .catch((e: unknown) => String(e)),
    );
    expect(message).toContain("set AZURE_TENANT_ID and AZURE_CLIENT_ID");
    expect(message).not.toContain(SP.AZURE_CLIENT_SECRET);
    expect(stub.calls).toEqual([]);
  });
});
