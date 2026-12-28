import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  bootOverStubbedStdio,
  connectOverStubbedStdio,
  handlerFor,
  payloadOf,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { startConnector } from "../src/server.ts";
import { captureTools } from "./fixtures.ts";

// These cases assert the TOOL SURFACE, not the consent gate. Gateway mode is the shape they were
// written against: the connector registers everything and executor.ts (I2) is the gate. Reset on
// BOTH sides — bun test runs many files in ONE process.
beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
});
afterEach(() => {
  resetConnectorModeForTests();
});

type Payload = {
  items?: unknown[];
  nextCursor?: string | null;
  luid?: string;
  name?: string;
  matches?: unknown[];
};

describe("tableau server", () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    process.env["TABLEAU_URL"] = "https://tab.example.com";
    process.env["TABLEAU_PAT_NAME"] = "pat";
    process.env["TABLEAU_PAT_SECRET"] = "secret";
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    delete process.env["TABLEAU_URL"];
    delete process.env["TABLEAU_PAT_NAME"];
    delete process.env["TABLEAU_PAT_SECRET"];
  });

  describe("environment variable validation", () => {
    // Each required variable, dropped one at a time. The error must NAME the
    // missing variable — a generic "not configured" would leave an operator
    // guessing which of the three they forgot.
    it.each(["TABLEAU_URL", "TABLEAU_PAT_NAME", "TABLEAU_PAT_SECRET"])(
      "throws if %s is missing",
      async (varName) => {
        delete process.env[varName];
        const tools = captureTools();
        await expect(handlerFor(tools, "tableau_get")({ id: "1" })).rejects.toThrow(
          `${varName} is not set`,
        );
      },
    );
  });

  describe("signin errors", () => {
    it("throws on non-ok signin response", async () => {
      globalThis.fetch = (async (_url: string) => {
        return new Response("Unauthorized", { status: 401 });
      }) as unknown as typeof fetch;

      const tools = captureTools();
      await expect(handlerFor(tools, "tableau_get")({ id: "1" })).rejects.toThrow(
        "Tableau signin 401",
      );
    });

    it("throws on missing token or site id", async () => {
      globalThis.fetch = (async (_url: string) => {
        return new Response(JSON.stringify({ credentials: { site: { id: "site-1" } } }), {
          status: 200,
        }); // missing token
      }) as unknown as typeof fetch;

      const tools = captureTools();
      await expect(handlerFor(tools, "tableau_get")({ id: "1" })).rejects.toThrow(
        "missing credentials.token or credentials.site.id",
      );
    });
  });

  describe("tableau_get", () => {
    it("returns view successfully by luid", async () => {
      globalThis.fetch = (async (url: string) => {
        const u = String(url);
        if (u.includes("/auth/signin")) {
          return new Response(
            JSON.stringify({ credentials: { token: "tok", site: { id: "site-1" } } }),
            { status: 200 },
          );
        }
        if (u.includes("/views")) {
          return new Response(
            JSON.stringify({ views: { view: [{ luid: "view-123", name: "My View" }] } }),
            { status: 200 },
          );
        }
        throw new Error("unexpected url");
      }) as unknown as typeof fetch;

      const tools = captureTools();
      const out = payloadOf<Payload>(await handlerFor(tools, "tableau_get")({ id: "view-123" }));
      expect(out).toEqual({ luid: "view-123", name: "My View" });
    });

    it("throws if view not found", async () => {
      globalThis.fetch = (async (url: string) => {
        const u = String(url);
        if (u.includes("/auth/signin")) {
          return new Response(
            JSON.stringify({ credentials: { token: "tok", site: { id: "site-1" } } }),
            { status: 200 },
          );
        }
        if (u.includes("/views")) {
          return new Response(
            JSON.stringify({ views: { view: [{ luid: "view-123", name: "My View" }] } }),
            { status: 200 },
          );
        }
        throw new Error("unexpected url");
      }) as unknown as typeof fetch;

      const tools = captureTools();
      await expect(handlerFor(tools, "tableau_get")({ id: "non-existent" })).rejects.toThrow(
        "Tableau view not found: non-existent",
      );
    });

    it("throws on non-ok views response", async () => {
      globalThis.fetch = (async (url: string) => {
        const u = String(url);
        if (u.includes("/auth/signin")) {
          return new Response(
            JSON.stringify({ credentials: { token: "tok", site: { id: "site-1" } } }),
            { status: 200 },
          );
        }
        if (u.includes("/views")) {
          return new Response("Bad Request", { status: 400 });
        }
        throw new Error("unexpected url");
      }) as unknown as typeof fetch;

      const tools = captureTools();
      await expect(handlerFor(tools, "tableau_get")({ id: "view-123" })).rejects.toThrow(
        "Tableau views 400",
      );
    });
  });

  describe("tableau_list", () => {
    it("returns views successfully", async () => {
      globalThis.fetch = (async (url: string) => {
        const u = String(url);
        if (u.includes("/auth/signin")) {
          return new Response(
            JSON.stringify({ credentials: { token: "tok", site: { id: "site-1" } } }),
            { status: 200 },
          );
        }
        if (u.includes("/views")) {
          return new Response(
            JSON.stringify({
              views: { view: [{ luid: "view-123", name: "My View" }] },
              pagination: { totalAvailable: 1 },
            }),
            { status: 200 },
          );
        }
        throw new Error("unexpected url");
      }) as unknown as typeof fetch;

      const tools = captureTools();
      const out = payloadOf<Payload>(
        await handlerFor(tools, "tableau_list")({ cursor: null, limit: 10 }),
      );
      expect(out.items).toHaveLength(1);
      expect(out.items![0]).toEqual({ luid: "view-123", name: "My View" });
      expect(out.nextCursor).toBeNull();
    });

    it("returns non-terminal nextCursor pagination successfully", async () => {
      globalThis.fetch = (async (url: string) => {
        const u = String(url);
        if (u.includes("/auth/signin")) {
          return new Response(
            JSON.stringify({ credentials: { token: "tok", site: { id: "site-1" } } }),
            { status: 200 },
          );
        }
        if (u.includes("/views")) {
          return new Response(
            JSON.stringify({
              views: { view: [{ luid: "view-123", name: "My View" }] },
              pagination: { totalAvailable: 11 },
            }),
            { status: 200 },
          );
        }
        throw new Error("unexpected url");
      }) as unknown as typeof fetch;

      const tools = captureTools();
      const out = payloadOf<Payload>(
        await handlerFor(tools, "tableau_list")({ cursor: null, limit: 10 }),
      );
      expect(out.items).toHaveLength(1);
      expect(out.nextCursor).toBe("2");
    });

    it("throws on non-ok views response", async () => {
      globalThis.fetch = (async (url: string) => {
        const u = String(url);
        if (u.includes("/auth/signin")) {
          return new Response(
            JSON.stringify({ credentials: { token: "tok", site: { id: "site-1" } } }),
            { status: 200 },
          );
        }
        if (u.includes("/views")) {
          return new Response("Bad Request", { status: 400 });
        }
        throw new Error("unexpected url");
      }) as unknown as typeof fetch;

      const tools = captureTools();
      await expect(handlerFor(tools, "tableau_list")({ cursor: null, limit: 10 })).rejects.toThrow(
        "Tableau views 400",
      );
    });

    it("reads an answer with no view list as an empty, final page", async () => {
      globalThis.fetch = (async (url: string) => {
        const u = String(url);
        if (u.includes("/auth/signin")) {
          return new Response(
            JSON.stringify({ credentials: { token: "tok", site: { id: "site-1" } } }),
            { status: 200 },
          );
        }
        if (u.includes("/views")) {
          return new Response(JSON.stringify({ views: {}, pagination: {} }), { status: 200 });
        }
        throw new Error("unexpected url");
      }) as unknown as typeof fetch;

      const tools = captureTools();
      const out = payloadOf<Payload>(
        await handlerFor(tools, "tableau_list")({ cursor: null, limit: 10 }),
      );
      expect(out.items).toEqual([]);
      expect(out.nextCursor).toBeNull();
    });
  });

  describe("tableau_search", () => {
    it("returns matched views successfully", async () => {
      globalThis.fetch = (async (url: string) => {
        const u = String(url);
        if (u.includes("/auth/signin")) {
          return new Response(
            JSON.stringify({ credentials: { token: "tok", site: { id: "site-1" } } }),
            { status: 200 },
          );
        }
        if (u.includes("/views")) {
          return new Response(
            JSON.stringify({
              views: {
                view: [
                  { luid: "v1", name: "Sales" },
                  { luid: "v2", name: "Marketing" },
                ],
              },
            }),
            { status: 200 },
          );
        }
        throw new Error("unexpected url");
      }) as unknown as typeof fetch;

      const tools = captureTools();
      const out = payloadOf<Payload>(
        await handlerFor(tools, "tableau_search")({ query: "sale", limit: 10 }),
      );
      expect(out.matches).toHaveLength(1);
      expect(out.matches![0]).toEqual({ luid: "v1", name: "Sales" });
    });
  });

  describe("startConnector", () => {
    it("starts a read-only server with tableau tools", async () => {
      // Booted over in-memory streams rather than by replacing the module that starts it: a
      // module mock is process-wide in bun and outlives the file that made it.
      const stdio = await bootOverStubbedStdio(startConnector);
      const client = await connectOverStubbedStdio(stdio);
      try {
        expect(client.getServerVersion()?.name).toBe("nimbus-tableau");
        expect((await client.listTools()).tools.map((t) => t.name)).toEqual([
          ...captureTools().keys(),
        ]);
      } finally {
        await client.close();
      }
    });
  });
});
