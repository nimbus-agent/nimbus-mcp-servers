import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  type CapturedTools,
  captureTools,
  type FetchStub,
  refusalSaying,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { MONDAY_TOOL_NAMES, registerMondayTools } from "../src/tools.ts";
import { columnValue, data, ENV, LABELS, sent, serve, TOKEN } from "./fake-monday.ts";

let tools: CapturedTools;
let http: FetchStub | undefined;

beforeEach(() => {
  resetConnectorModeForTests();
  setConnectorMode("gateway");
  tools = captureTools(registerMondayTools);
});

afterEach(() => {
  http?.restore();
  http = undefined;
  resetConnectorModeForTests();
});

function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  return withEnv(ENV, () => tools.callJson(name, args));
}

const BOARD = {
  id: "42",
  name: "Delivery",
  description: null,
  state: "active",
  board_kind: "public",
  type: "board",
  hierarchy_type: "classic",
  url: "https://acme.monday.com/boards/42",
  items_count: 3,
};

const ROW = {
  id: "555",
  name: "Fix checkout",
  url: "https://acme.monday.com/boards/42/pulses/555",
  state: "active",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
  board: { id: "42" },
  group: { id: "topics", title: "This week" },
  parent_item: null,
};

describe("requests", () => {
  it("registers the tools it names", () => {
    expect(tools.names()).toEqual([...MONDAY_TOOL_NAMES].sort((a, b) => a.localeCompare(b)));
  });

  it("goes to api.monday.com with the token in Authorization and the pinned version", async () => {
    http = serve(data({ boards: [] }));
    await call("monday_board_list", {});
    const request = http.only;
    expect([request.method, request.url, request.redirect]).toEqual([
      "POST",
      "https://api.monday.com/v2",
      "manual",
    ]);
    expect(request.headers["authorization"]).toBe(TOKEN);
    expect(request.headers["api-version"]).toBe("2026-10");
    expect(request.headers["idempotency-key"]).toBeUndefined();
    expect(`${request.url}${request.body ?? ""}`).not.toContain(TOKEN);
  });

  it("keeps a caller's text in the variables, out of the query", async () => {
    http = serve(data({ users: [] }));
    const query = 'a") { id } me { token';
    await call("monday_user_search", { query });
    expect(sent(http.only).variables["name"]).toBe(query);
    expect(sent(http.only).query).not.toContain("token");
  });
});

describe("boards", () => {
  it("lists one page and leaves out boards that hold no items", async () => {
    http = serve(data({ boards: [BOARD, { ...BOARD, id: "43", type: "document" }] }));
    expect(await call("monday_board_list", { limit: 2 })).toEqual({
      boards: [BOARD],
      page: 1,
      next_page: 2,
    });
    expect(sent(http.only).variables).toEqual({ limit: 2, page: 1 });
  });

  it("has no next page after a short one", async () => {
    http = serve(data({ boards: [BOARD] }));
    expect(await call("monday_board_list", {})).toMatchObject({ next_page: null });
  });

  it("gives a board's columns, and a status column's label ids and which mean done", async () => {
    const columns = [
      { id: "name", title: "Name", type: "name", archived: false, settings: {} },
      {
        id: "status",
        title: "Status",
        type: "status",
        description: "Where it stands",
        archived: false,
        settings: JSON.stringify({ labels: LABELS }),
      },
      { id: "gone", title: "Gone", type: "text", archived: true },
    ];
    const groups = [{ id: "topics", title: "This week", archived: false }];
    http = serve(data({ boards: [{ ...BOARD, columns, groups }] }));
    expect(await call("monday_board_get", { boardId: "42" })).toEqual({
      ...BOARD,
      groups: [{ id: "topics", title: "This week" }],
      columns: [
        { id: "name", title: "Name", type: "name" },
        {
          id: "status",
          title: "Status",
          type: "status",
          description: "Where it stands",
          labels: [
            { label_id: 0, label: "Working on it", is_done: false, deactivated: false },
            { label_id: 1, label: "Done", is_done: true, deactivated: false },
            { label_id: 7, label: "Old", is_done: false, deactivated: true },
          ],
        },
      ],
    });
  });

  it("shows a label that is not text as its JSON", async () => {
    const labels = [
      { id: 1, label: { text: "Done" } },
      { id: 2, label: null },
      { id: 3, label: 4 },
    ];
    const column = { id: "s", title: "S", type: "status", settings: { labels } };
    http = serve(data({ boards: [{ ...BOARD, columns: [column], groups: [] }] }));
    const got = await call("monday_board_get", { boardId: "42" });
    expect(got).toMatchObject({
      columns: [{ labels: [{ label: '{"text":"Done"}' }, { label: "" }, { label: "4" }] }],
    });
  });

  it("says so when there is no such board", async () => {
    http = serve(data({ boards: [] }));
    await expect(call("monday_board_get", { boardId: "9" })).rejects.toThrow("no board 9");
  });
});

describe("items", () => {
  it("lists a board's items, newest change first", async () => {
    http = serve(data({ boards: [{ items_page: { cursor: "next-1", items: [ROW] } }] }));
    expect(await call("monday_item_list", { boardId: "42" })).toEqual({
      items: [ROW],
      cursor: "next-1",
    });
    expect(sent(http.only).variables).toEqual({
      ids: ["42"],
      limit: 50,
      query: { order_by: [{ column_id: "__last_updated__", direction: "desc" }] },
    });
  });

  it("follows a cursor with next_items_page", async () => {
    http = serve(data({ next_items_page: { cursor: null, items: [] } }));
    expect(await call("monday_item_list", { boardId: "42", limit: 100, cursor: "c" })).toEqual({
      items: [],
      cursor: null,
    });
    expect(sent(http.only).query).toContain("next_items_page");
    expect(sent(http.only).variables).toEqual({ cursor: "c", limit: 100 });
  });

  it("refuses a page over 100", async () => {
    await expect(call("monday_item_list", { boardId: "42", limit: 101 })).rejects.toThrow();
  });

  it("gets an item with named columns, status labels, subitems and comments", async () => {
    const item = {
      ...ROW,
      board: { id: "42", name: "Delivery" },
      creator: { id: "11", name: "Ada" },
      subitems: [{ id: "556", board: { id: "43" } }],
      column_values: [
        columnValue("status", { label_id: 1, label: "Done", is_done: true, text: "Done" }),
        columnValue("date4", {
          text: "2027-01-02",
          value: '{"date":"2027-01-02","time":null}',
          date: "2027-01-02",
          time: "",
        }),
      ],
      updates: [
        {
          id: "900",
          text_body: "x".repeat(20_000),
          created_at: "2026-12-20T10:00:00Z",
          creator: { id: "11", name: "Ada" },
        },
      ],
    };
    http = serve(data({ items: [item] }));
    const got = (await call("monday_item_get", { itemId: "555" })) as {
      columns: unknown[];
      comments: { text: string }[];
      subitems: unknown[];
      board: unknown;
    };
    expect(got.board).toEqual({ id: "42", name: "Delivery" });
    expect(got.subitems).toEqual([{ id: "556", board_id: "43" }]);
    expect(got.columns[0]).toMatchObject({
      id: "status",
      title: "Status",
      type: "status",
      label_id: 1,
      is_done: true,
    });
    expect(got.columns[0]).toHaveProperty("labels.1.is_done", true);
    expect(got.columns[1]).toEqual({
      id: "date4",
      title: "Due date",
      type: "date",
      text: "2027-01-02",
      value: { date: "2027-01-02", time: null },
      date: "2027-01-02",
      time: "",
    });
    expect(got.comments[0]?.text.length).toBeLessThan(16_500);
    expect(sent(http.only).query).toContain("updates(limit: 20)");
  });

  it("refuses an id that is not digits, before sending", async () => {
    http = serve(data({}));
    await expect(call("monday_item_get", { itemId: "5 OR 1" })).rejects.toThrow(
      refusalSaying("a monday id: digits only"),
    );
    expect(http.calls).toEqual([]);
  });
});

describe("users", () => {
  it("searches by name, and by address when there is an @", async () => {
    const user = { id: "11", name: "Ada", email: "ada@example.test" };
    http = serve(data({ users: [user] }));
    expect(await call("monday_user_search", { query: "Ada" })).toEqual({ users: [user] });
    await call("monday_user_search", { query: "ada@example.test", limit: 5 });
    expect(http.calls.map((c) => sent(c).variables)).toEqual([
      { name: "Ada", limit: 25 },
      { emails: ["ada@example.test"], limit: 5 },
    ]);
  });
});
