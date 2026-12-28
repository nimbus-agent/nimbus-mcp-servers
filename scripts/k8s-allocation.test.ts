/**
 * The Allocation reader the `opencost` and `kubecost` connectors share, driven through each
 * connector's own API description. Reply shapes are the documented ones (UNVERIFIED against a
 * running instance).
 */
import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { KUBECOST_API } from "../connectors/kubecost/src/tools.ts";
import { OPENCOST_API, OPENCOST_TOOL_NAMES } from "../connectors/opencost/src/tools.ts";
import type { CostRow } from "../shared/cost-kit.ts";
import { registerAllocationTools } from "../shared/k8s-allocation.ts";
import { captureTools, type FetchStub, stubFetch, withEnv } from "./connector-tool-harness.ts";
import { KUBECOST_BASE, ODD_REPLY, OPENCOST_BASE, TWO_DAYS } from "./k8s-allocation-fixtures.ts";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const NOW = Date.UTC(2026, 10, 22, 10, 30);

const CASES = [
  {
    id: "opencost",
    api: OPENCOST_API,
    names: OPENCOST_TOOL_NAMES,
    base: OPENCOST_BASE,
    urlEnv: "OPENCOST_URL",
    tokenEnv: "OPENCOST_TOKEN",
    path: "/allocation",
    idle: "includeIdle",
    step: true,
  },
  {
    id: "kubecost",
    api: KUBECOST_API,
    names: ["kubecost_allocation_list"],
    base: KUBECOST_BASE,
    urlEnv: "KUBECOST_URL",
    tokenEnv: "KUBECOST_TOKEN",
    path: "/model/allocation",
    idle: "idle",
    step: false,
  },
] as const;

interface Body {
  items: CostRow[];
  skipped: number;
  nextCursor: string | null;
}

/** The key of a row: its one group's value. */
function keyOf(row: CostRow | undefined): string | null | undefined {
  return row?.groups[0]?.value;
}

function bodyOf(result: unknown): Body {
  return JSON.parse(String((result as { content: { text: string }[] }).content[0]?.text)) as Body;
}

let http: FetchStub | undefined;
afterEach(() => {
  http?.restore();
  http = undefined;
});

for (const c of CASES) {
  describe(`${c.id}_allocation_list`, () => {
    const tool = `${c.id}_allocation_list`;
    const surface = () =>
      captureTools((reg) => registerAllocationTools(reg, { ...c.api, now: () => NOW }));
    const env = (extra: Record<string, string | undefined> = {}) => ({
      [c.urlEnv]: c.base,
      [c.tokenEnv]: undefined,
      ...extra,
    });

    it("registers exactly one tool", () => {
      expect(surface().registrationOrder()).toEqual([...c.names]);
    });

    it("sends one GET with a UTC-midnight window", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify(TWO_DAYS));
      await withEnv(env({ [c.urlEnv]: `${c.base}/` }), () => tools.call(tool, {}));
      const req = http.only;
      expect(req.method).toBe("GET");
      expect(req.body).toBeUndefined();
      const url = new URL(req.url);
      expect(url.origin + url.pathname).toBe(`${c.base}${c.path}`);
      expect(url.searchParams.get("window")).toBe(
        `${String(Date.UTC(2026, 10, 15) / 1000)},${String(NOW / 1000)}`,
      );
      expect(url.searchParams.get("aggregate")).toBe("namespace");
      expect(url.searchParams.get("accumulate")).toBe("false");
      expect(url.searchParams.get(c.idle)).toBe("false");
      expect(url.searchParams.get("step")).toBe(c.step ? "1d" : null);
      expect(req.headers["authorization"]).toBeUndefined();
    });

    it("also accepts a plain http base, as a cluster-local service is usually served", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify(TWO_DAYS));
      await withEnv(env({ [c.urlEnv]: "http://127.0.0.1:9003/prefix" }), () =>
        tools.call(tool, {}),
      );
      const url = new URL(http.only.url);
      expect(url.protocol).toBe("http:");
      expect(url.pathname).toBe(`/prefix${c.path}`);
    });

    it("returns a CostRow per allocation per day", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify(TWO_DAYS));
      const body = bodyOf(await withEnv(env(), () => tools.call(tool, {})));
      expect(body.items.map((i) => [i.date, keyOf(i), i.amount])).toEqual([
        ["2026-11-20", "default", 2],
        ["2026-11-20", "kube-system", 3.25],
        ["2026-11-21", "default", 3],
      ]);
      expect(body.items[0]).toEqual({
        date: "2026-11-20",
        amount: 2,
        currency: null,
        groups: [{ name: "namespace", value: "default" }],
        breakdown: {
          cpuCost: 1.5,
          ramCost: 0.5,
          gpuCost: 0,
          pvCost: 0,
          networkCost: 0,
          loadBalancerCost: 0,
          sharedCost: 0,
          externalCost: 0,
        },
        usage: { minutes: 1440 },
        attributes: {
          cluster: "default-cluster",
          namespace: "default",
          start: "2026-11-20T00:00:00Z",
          end: "2026-11-21T00:00:00Z",
        },
      });
      expect(body.skipped).toBe(0);
      expect(body.nextCursor).toBeNull();
    });

    it("names the group after the requested aggregate", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify(TWO_DAYS));
      const body = bodyOf(
        await withEnv(env(), () => tools.call(tool, { aggregate: "label:team" })),
      );
      expect(body.items[0]?.groups).toEqual([{ name: "label:team", value: "default" }]);
    });

    it("sends the optional bearer token only when set, and passes idle and aggregate", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify(TWO_DAYS));
      await withEnv(env({ [c.tokenEnv]: "tok-1" }), () =>
        tools.call(tool, { includeIdle: true, aggregate: "label:app" }),
      );
      expect(http.only.headers["authorization"]).toBe("Bearer tok-1");
      const url = new URL(http.only.url);
      expect(url.searchParams.get(c.idle)).toBe("true");
      expect(url.searchParams.get("aggregate")).toBe("label:app");
    });

    it("skips a row whose totalCost is not a finite number, never zeroes it", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify(ODD_REPLY));
      const body = bodyOf(await withEnv(env(), () => tools.call(tool, {})));
      // Skipped: `odd` (totalCost "NaN"), `stringy` (totalCost "12"), `undated`, `nope` (not an object).
      expect(body.items).toHaveLength(1);
      expect(body.items[0]?.amount).toBe(4.5);
      expect(body.skipped).toBe(4);
    });

    it("omits a non-finite component from breakdown, never zeroes it", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify(ODD_REPLY));
      const body = bodyOf(await withEnv(env(), () => tools.call(tool, {})));
      expect(body.items[0]?.breakdown).toEqual({ ramCost: 1.5 });
      expect(body.items[0]?.attributes).toEqual({
        start: "2026-11-20T00:00:00Z",
        name: "good-name",
      });
    });

    it("pages by offset over a stable order, asking the service for each page", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify(TWO_DAYS));
      const first = bodyOf(await withEnv(env(), () => tools.call(tool, { limit: 2 })));
      expect(first.items.map((i) => keyOf(i))).toEqual(["default", "kube-system"]);
      // `<offset>:<window start>,<window end>`: the window is the one this listing started with.
      expect(first.nextCursor).toBe(
        `2:${String(Date.UTC(2026, 10, 15) / 1000)},${String(NOW / 1000)}`,
      );
      const second = bodyOf(
        await withEnv(env(), () => tools.call(tool, { limit: 2, cursor: first.nextCursor })),
      );
      expect(second.items.map((i) => [i.date, keyOf(i)])).toEqual([["2026-11-21", "default"]]);
      expect(second.nextCursor).toBeNull();
      expect(http.calls).toHaveLength(2);
      await withEnv(env(), async () => {
        await expect(tools.call(tool, { cursor: "abc" })).rejects.toThrow("nextCursor");
        await expect(tools.call(tool, { cursor: "0" })).rejects.toThrow("nextCursor");
        await expect(tools.call(tool, { cursor: "2" })).rejects.toThrow("nextCursor");
        await expect(tools.call(tool, { cursor: "2:5,5" })).rejects.toThrow("after sinceMs");
      });
      expect(http.calls).toHaveLength(2);
    });

    it("refuses a cursor whose window is longer than 62 days, before any request", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify(TWO_DAYS));
      const cursor = `2:0,${String(63 * 86_400)}`;
      await withEnv(env(), async () => {
        await expect(tools.call(tool, { cursor })).rejects.toThrow("may not exceed 62 days");
      });
      expect(http.calls).toHaveLength(0);
    });

    it("reads every page of one listing in the same window, even after UTC midnight", async () => {
      let clock = NOW;
      const tools = captureTools((reg) =>
        registerAllocationTools(reg, { ...c.api, now: () => clock }),
      );
      http = stubFetch(JSON.stringify(TWO_DAYS));
      const first = bodyOf(await withEnv(env(), () => tools.call(tool, { limit: 2 })));
      clock = Date.UTC(2026, 10, 23, 0, 5); // past midnight between two pages
      await withEnv(env(), () => tools.call(tool, { limit: 2, cursor: first.nextCursor }));
      const windows = http.calls.map((r) => new URL(r.url).searchParams.get("window"));
      expect(windows).toHaveLength(2);
      expect(windows[1]).toBe(windows[0]);
    });

    it("refuses reversed endpoints even when rounding would make them look valid", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify(TWO_DAYS));
      await withEnv(env(), async () => {
        await expect(
          tools.call(tool, {
            sinceMs: Date.UTC(2026, 10, 22, 18),
            untilMs: Date.UTC(2026, 10, 22, 12),
          }),
        ).rejects.toThrow("after sinceMs");
      });
      expect(http.calls).toHaveLength(0);
    });

    it("refuses a reply with no data array instead of reading it as an empty page", async () => {
      const tools = surface();
      for (const reply of [{ code: 200 }, { code: 200, data: null }, { code: 200, data: {} }]) {
        http?.restore();
        http = stubFetch(JSON.stringify(reply));
        await withEnv(env(), async () => {
          await expect(tools.call(tool, {})).rejects.toThrow("no data array");
        });
      }
      http?.restore();
      http = stubFetch(JSON.stringify({ code: 200, data: [] }));
      const empty = bodyOf(await withEnv(env(), () => tools.call(tool, {})));
      expect(empty).toEqual({ items: [], nextCursor: null, skipped: 0 });
    });

    it("sends a token only over https or a loopback http base", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify(TWO_DAYS));
      await withEnv(
        env({ [c.urlEnv]: "http://cost.example.com", [c.tokenEnv]: "tok" }),
        async () => {
          await expect(tools.call(tool, {})).rejects.toThrow("must be https");
        },
      );
      expect(http.calls).toHaveLength(0);
      for (const base of [
        "https://cost.example.com",
        "http://localhost:9003",
        "http://[::1]:9003",
      ]) {
        await withEnv(env({ [c.urlEnv]: base, [c.tokenEnv]: "tok" }), () => tools.call(tool, {}));
      }
      expect(http.calls).toHaveLength(3);
      expect(http.calls.every((r) => r.headers["authorization"] === "Bearer tok")).toBe(true);
    });

    it("refuses a bad window before any request, and a non-200 code or HTTP status after one", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify({ code: 500, data: null }));
      await withEnv(env(), async () => {
        await expect(tools.call(tool, { sinceMs: 0, untilMs: NOW })).rejects.toThrow(
          "may not exceed 62 days",
        );
        await expect(
          tools.call(tool, { sinceMs: NOW, untilMs: Date.UTC(2026, 10, 21) }),
        ).rejects.toThrow("after sinceMs");
        expect(http?.calls).toHaveLength(0);
        await expect(tools.call(tool, {})).rejects.toThrow("500");
      });
      http.restore();
      http = stubFetch({ status: 503, body: "down" });
      await withEnv(env(), async () => {
        await expect(tools.call(tool, {})).rejects.toThrow("503");
      });
    });

    it("refuses a URL that is not a plain http(s) base, naming the variable", async () => {
      const tools = surface();
      http = stubFetch(JSON.stringify(TWO_DAYS));
      for (const bad of [
        "ftp://x",
        "http://u:p@h:9003",
        "http://h:9003/?a=1",
        "http://h/#f",
        "nope",
      ]) {
        await withEnv(env({ [c.urlEnv]: bad }), async () => {
          await expect(tools.call(tool, {})).rejects.toThrow(c.urlEnv);
        });
      }
      await withEnv(env({ [c.urlEnv]: undefined }), async () => {
        await expect(tools.call(tool, {})).rejects.toThrow(`${c.urlEnv} is not set`);
      });
      expect(http.calls).toHaveLength(0);
    });

    it("accepts only a plain aggregate or label:/annotation:<name>", () => {
      const schema = surface().get(tool).schema as {
        safeParse: (v: unknown) => { success: boolean };
      };
      expect(schema.safeParse({ aggregate: "namespace,pod" }).success).toBe(false);
      expect(schema.safeParse({ aggregate: "label:" }).success).toBe(false);
      expect(schema.safeParse({ aggregate: "label:team" }).success).toBe(true);
    });

    it("declares its own HITL actions, no static host, and the shared reader has no consent kit", () => {
      const manifest = JSON.parse(
        readFileSync(join(ROOT, "connectors", c.id, "nimbus.extension.json"), "utf8"),
      ) as { permissions: { network: string[] }; hitlRequired: string[] };
      // OpenCost has no write API; Kubecost's budget writes are its own, not the shared reader's.
      expect(manifest.hitlRequired).toEqual(c.id === "kubecost" ? ["write", "delete"] : []);
      expect(manifest.permissions.network).toEqual([]);
      const source = readFileSync(join(ROOT, "shared", "k8s-allocation.ts"), "utf8");
      expect(source).not.toContain("createWriteToolRegistrar");
      expect(source).not.toContain("consent-kit");
    });
  });
}
