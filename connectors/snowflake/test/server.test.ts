import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { payloadOf } from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import type { McpListResult } from "../../../shared/mcp-tool-kit.ts";
import { captureTools, statementsResponse } from "./fixtures.ts";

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

type Handler = (args: unknown) => Promise<McpListResult>;

describe("snowflake server main tools", () => {
  const origFetch = globalThis.fetch;
  const origAccount = process.env["SNOWFLAKE_ACCOUNT"];
  const origToken = process.env["SNOWFLAKE_TOKEN"];
  let fetchCalls = 0;

  beforeEach(() => {
    fetchCalls = 0;
    process.env["SNOWFLAKE_ACCOUNT"] = "acme-xy12345";
    process.env["SNOWFLAKE_TOKEN"] = "tok";
    globalThis.fetch = (async (_url: string, _init?: RequestInit) => {
      fetchCalls++;
      return new Response(
        statementsResponse([
          ["DB1", "PUBLIC", "USERS", "100", "2026-01-01T00:00:00Z"],
          ["DB1", "PUBLIC", "ORDERS", "500", "2026-01-02T00:00:00Z"],
        ]),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    if (origAccount !== undefined) process.env["SNOWFLAKE_ACCOUNT"] = origAccount;
    else delete process.env["SNOWFLAKE_ACCOUNT"];

    if (origToken !== undefined) process.env["SNOWFLAKE_TOKEN"] = origToken;
    else delete process.env["SNOWFLAKE_TOKEN"];
  });

  it("snowflake_get returns a specific table when found", async () => {
    const handler = captureTools().get("snowflake_get") as Handler;
    const res = await handler({ id: "DB1.PUBLIC.USERS" });
    const out = payloadOf(res);
    expect(out).toEqual({
      database_name: "DB1",
      schema_name: "PUBLIC",
      table_name: "USERS",
      row_count: 100,
      last_altered: "2026-01-01T00:00:00Z",
      columns: [],
      columns_complete: true,
    });
    expect(fetchCalls).toBe(2); // the tables, then the one schema's columns
  });

  it("snowflake_get rejects when the table is not found", async () => {
    const handler = captureTools().get("snowflake_get") as Handler;
    await expect(handler({ id: "DB1.PUBLIC.UNKNOWN" })).rejects.toThrow(
      /Snowflake table not found/,
    );
  });

  it("snowflake_search returns matched tables via filterSnowflakeTables", async () => {
    const handler = captureTools().get("snowflake_search") as Handler;
    const res = await handler({ query: "ORDER", limit: 10 });
    const out = payloadOf(res);
    expect(Array.isArray(out["matches"])).toBe(true);
    expect(out["matches"]).toHaveLength(1);
    expect((out["matches"] as unknown[])[0]).toMatchObject({
      table_name: "ORDERS",
    });
  });

  it("throws when SNOWFLAKE_ACCOUNT is unset", async () => {
    delete process.env["SNOWFLAKE_ACCOUNT"];
    const handler = captureTools().get("snowflake_get") as Handler;
    await expect(handler({ id: "DB1.PUBLIC.USERS" })).rejects.toThrow(
      "SNOWFLAKE_ACCOUNT is not set",
    );
  });

  it("throws when SNOWFLAKE_TOKEN is unset", async () => {
    delete process.env["SNOWFLAKE_TOKEN"];
    const handler = captureTools().get("snowflake_get") as Handler;
    await expect(handler({ id: "DB1.PUBLIC.USERS" })).rejects.toThrow("SNOWFLAKE_TOKEN is not set");
  });

  it("throws when the snowflake api returns a non-OK status", async () => {
    globalThis.fetch = (async () => {
      return new Response("internal error from snowflake", { status: 500 });
    }) as unknown as typeof fetch;
    const handler = captureTools().get("snowflake_get") as Handler;
    await expect(handler({ id: "DB1.PUBLIC.USERS" })).rejects.toThrow(/Snowflake 500:/);
  });

  it("reads statement rows defensively, keeping only what it can name", async () => {
    // An unnamed column is dropped, a data row that is not an array is skipped, and a blank
    // row_count is left as given rather than turned into 0. A cursor that is not a number
    // pages from the start.
    const statements: string[] = [];
    globalThis.fetch = (async (_url: string, init: { body: string }) => {
      statements.push((JSON.parse(init.body) as { statement: string }).statement);
      return new Response(
        JSON.stringify({
          resultSetMetaData: {
            rowType: [{ name: "DATABASE_NAME" }, {}, { name: "TABLE_NAME" }, { name: "ROW_COUNT" }],
          },
          data: [["DB1", "dropped", "EVENTS", ""], "not-a-row", ["DB1", "x", "LOGS", "7"]],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const out = payloadOf(
      await (captureTools().get("snowflake_list") as Handler)({ cursor: "not-a-number" }),
    );
    expect(out["items"]).toEqual([
      {
        database_name: "DB1",
        table_name: "EVENTS",
        row_count: "",
        columns: [],
        columns_complete: false,
      },
      {
        database_name: "DB1",
        table_name: "LOGS",
        row_count: 7,
        columns: [],
        columns_complete: false,
      },
    ]);
    expect(out["nextCursor"]).toBeNull();
    expect(statements[0]).toEndWith("LIMIT 200 OFFSET 0");
  });

  it("matches a table missing part of its name by the parts it does have", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          resultSetMetaData: {
            rowType: [{ name: "DATABASE_NAME" }, { name: "SCHEMA_NAME" }, { name: "TABLE_NAME" }],
          },
          data: [
            ["DB1", null, "EVENTS"],
            [null, "PUBLIC", 7],
          ],
        }),
        { status: 200 },
      )) as unknown as typeof fetch;
    const get = captureTools().get("snowflake_get") as Handler;
    expect(payloadOf(await get({ id: "db1..events" }))).toEqual({
      database_name: "DB1",
      schema_name: null,
      table_name: "EVENTS",
      columns: [],
      columns_complete: false,
    });
    expect(payloadOf(await get({ id: ".public." }))).toEqual({
      database_name: null,
      schema_name: "PUBLIC",
      table_name: 7,
      columns: [],
      columns_complete: false,
    });
  });

  it("finds no rows in an answer without metadata or data", async () => {
    globalThis.fetch = (async () =>
      new Response('{"code":"390318","message":"session expired"}', {
        status: 200,
      })) as unknown as typeof fetch;
    const out = payloadOf(
      await (captureTools().get("snowflake_search") as Handler)({ query: "events" }),
    );
    expect(out).toEqual({ matches: [] });
  });
});
