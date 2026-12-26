import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  approvedStandaloneWrite,
  type CapturedTools,
  captureStandaloneTools,
  captureTools,
  type FetchStub,
  type RecordedRequest,
  withEnv,
} from "../../../scripts/connector-tool-harness.ts";
import { resetConnectorModeForTests, setConnectorMode } from "../../../shared/connector-mode.ts";
import { registerMondayTools } from "../src/tools.ts";
import { columnValue, data, ENV, ITEM, monday, sent, serve } from "./fake-monday.ts";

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

const LONG = "x".repeat(2001);

const mutations = (stub: FetchStub) =>
  stub.calls.map(sent).filter((s) => s.query.includes("mutation"));

/** The reply to a column write: the item with the column as it now is. */
function written(field: string, column: Record<string, unknown> | undefined, name = ITEM.name) {
  return () =>
    data({
      [field]: { id: ITEM.id, name, column_values: column === undefined ? [] : [column] },
    });
}

const simple = (column: Record<string, unknown> | undefined, name?: string) =>
  monday(written("change_simple_column_value", column, name));
const json = (column: Record<string, unknown>) => monday(written("change_column_value", column));

describe("additions", () => {
  it("creates an item with its name and group, and nothing else", async () => {
    http = serve(data({ create_item: { id: "556", name: "New", url: "u" } }));
    expect(await call("monday_item_create", { boardId: "42", name: "New" })).toEqual({
      ok: true,
      board_id: "42",
      item: { id: "556", name: "New", url: "u" },
    });
    await call("monday_item_create", { boardId: "42", name: "New", groupId: "topics" });
    expect(http.calls.map((c) => sent(c).variables)).toEqual([
      { boardId: "42", name: "New" },
      { boardId: "42", name: "New", groupId: "topics" },
    ]);
    expect(sent(http.calls[0] as RecordedRequest).query).not.toContain("create_labels_if_missing");
  });

  it("adds a comment with the body as a variable", async () => {
    http = serve(data({ create_update: { id: "900", created_at: "now" } }));
    await call("monday_comment_add", { itemId: "555", body: "<p>done</p>" });
    expect(sent(http.only).variables).toEqual({ itemId: "555", body: "<p>done</p>" });
  });
});

describe("monday_item_update", () => {
  const update = (columnId: string, value: string) =>
    call("monday_item_update", { itemId: "555", columnId, value });

  it("renames, on the board the item is on, and reports what was there", async () => {
    http = serve(simple(undefined, "Better name"));
    expect(await update("name", "Better name")).toEqual({
      ok: true,
      item_id: "555",
      column_id: "name",
      before: { id: "name", title: "Name", type: "name", text: "Fix checkout" },
      after: { id: "name", title: "Name", type: "name", text: "Better name" },
      confirmed: true,
    });
    expect(mutations(http).map((m) => m.variables)).toEqual([
      { boardId: "42", itemId: "555", columnId: "name", value: "Better name" },
    ]);
  });

  it("writes a date and a time, compared with the raw UTC value", async () => {
    const after = columnValue("date4", {
      value: '{"date":"2027-02-01","time":"09:00:00"}',
      date: "2027-02-01",
      time: "11:00",
    });
    http = serve(simple(after));
    expect(await update("date4", "2027-02-01 09:00:00")).toMatchObject({ confirmed: true });
  });

  it("empties a date and a long text", async () => {
    http = serve(simple(columnValue("date4")));
    expect(await update("date4", "")).toMatchObject({ confirmed: true });
    http.restore();
    http = serve(simple(columnValue("long", { text: "" })));
    expect(await update("long", "")).toMatchObject({ confirmed: true });
  });

  it("does not confirm an emptied column that the answer leaves out", async () => {
    for (const answer of [undefined, columnValue("date4")]) {
      http?.restore();
      http = serve(simple(answer));
      expect(await update("text", "")).toMatchObject({ confirmed: false });
    }
  });

  it("says when monday's answer does not show the change", async () => {
    http = serve(simple(columnValue("text", { text: "old note" })));
    const got = await update("text", "new note");
    expect(got).toMatchObject({ confirmed: false });
    expect(got).toHaveProperty("note");
  });

  it.each([
    ["status", "Done", "is a status column"],
    ["people", "11", "is a people column"],
    ["nope", "x", 'has no column "nope"'],
    ["name", "", "an item name is 1 to 255 characters"],
    ["long", LONG, "at most 2000"],
    ["date4", "tomorrow", "a date is"],
  ])("refuses column %s, sending no change", async (columnId, value, why) => {
    http = serve(simple(undefined));
    await expect(update(columnId, value)).rejects.toThrow(why);
    expect(mutations(http)).toEqual([]);
  });
});

describe("monday_item_status_set", () => {
  const set = (labelId: number) =>
    call("monday_item_status_set", { itemId: "555", columnId: "status", labelId });

  it("sends the label's id and never asks for a label to be made", async () => {
    http = serve(json(columnValue("status", { label_id: 1, label: "Done" })));
    expect(await set(1)).toMatchObject({
      before: { label_id: 0, label: "Working on it" },
      after: { label_id: 1, label: "Done" },
      confirmed: true,
    });
    const [mutation] = mutations(http);
    expect(mutation?.variables["value"]).toBe('{"index":1}');
    expect(mutation?.query).not.toContain("create_labels_if_missing");
  });

  it.each([3, 7])("refuses label %p, which the board does not offer", async (labelId) => {
    http = serve(json(columnValue("status")));
    await expect(set(labelId)).rejects.toThrow('its labels: 0 "Working on it", 1 "Done"');
    expect(mutations(http)).toEqual([]);
  });

  it("does not confirm a rolled-up cell that monday left as it was", async () => {
    const rollup = columnValue("status", {
      battery_value: [
        { key: "0", count: 1 },
        { key: "1", count: 1 },
      ],
    });
    http = serve(json(rollup));
    expect(await set(1)).toMatchObject({ confirmed: false });
  });
});

describe("monday_item_assign", () => {
  const assign = (args: Record<string, unknown>) =>
    call("monday_item_assign", { itemId: "555", columnId: "people", ...args });

  it("sends everyone who is to be in the column, and reports who was", async () => {
    const after = columnValue("people", {
      persons_and_teams: [
        { id: 12, kind: "person" },
        { id: 99, kind: "team" },
      ],
    });
    http = serve(json(after));
    expect(await assign({ userIds: ["12"], teamIds: ["99"] })).toMatchObject({
      before: {
        text: "Ada, Platform",
        persons_and_teams: [
          { id: 11, kind: "person" },
          { id: 99, kind: "team" },
        ],
      },
      confirmed: true,
    });
    expect(JSON.parse(String(mutations(http)[0]?.variables["value"]))).toEqual({
      personsAndTeams: [
        { id: 12, kind: "person" },
        { id: 99, kind: "team" },
      ],
    });
  });

  it("empties the column with an empty string", async () => {
    http = serve(simple(columnValue("people", { persons_and_teams: [] })));
    expect(await assign({ userIds: [] })).toMatchObject({ confirmed: true });
    expect(mutations(http)[0]?.variables["value"]).toBe("");
  });

  it("refuses an id too large to send as a number", async () => {
    await expect(assign({ userIds: ["90071992547409930"] })).rejects.toThrow("too large");
  });
});

describe("standalone", () => {
  beforeEach(() => {
    resetConnectorModeForTests();
    setConnectorMode("standalone");
  });

  const SCOPE = { NIMBUS_MCP_MONDAY_WRITE_SCOPE: "item:555,board:42" };

  /** Registers under the scope, which is read at registration, and makes one call. */
  async function standaloneCall(tool: string, args: Record<string, unknown>) {
    return withEnv({ ...ENV, ...SCOPE }, async () => {
      const capture = captureStandaloneTools(registerMondayTools, {
        elicitation: true,
        answer: { action: "decline" },
      });
      const answer = await capture.tools.callJson(tool, args);
      return { answer, prompts: capture.prompts };
    });
  }

  it("shows who is assigned now in the prompt, and a refusal changes nothing", async () => {
    http = serve(json(columnValue("people")));
    const args = { itemId: "555", columnId: "people", userIds: ["12"] };
    const { prompts } = await standaloneCall("monday_item_assign", args);
    expect(prompts).toHaveLength(1);
    for (const shown of ["Fix checkout", "Delivery", "Owner", "Ada, Platform", '"id": 12']) {
      expect(prompts[0]).toContain(shown);
    }
    expect(mutations(http)).toEqual([]);
  });

  it("asks nothing for a label the board does not have", async () => {
    http = serve(json(columnValue("status")));
    const args = { itemId: "555", columnId: "status", labelId: 3 };
    const { answer, prompts } = await standaloneCall("monday_item_status_set", args);
    expect(answer).toMatchObject({ ok: false, error: expect.stringContaining("no label") });
    expect(prompts).toEqual([]);
    expect(mutations(http)).toEqual([]);
  });

  it("changes nothing when someone was assigned while the prompt was open", async () => {
    let reads = 0;
    const people = (ids: number[]) =>
      columnValue("people", { persons_and_teams: ids.map((id) => ({ id, kind: "person" })) });
    http = serve((request) => {
      if (sent(request).query.includes("mutation")) return undefined;
      reads += 1;
      return data({ items: [{ ...ITEM, column_values: [people(reads === 1 ? [11] : [11, 13])] }] });
    });
    const run = await withEnv(ENV, () =>
      approvedStandaloneWrite(registerMondayTools, SCOPE, "monday_item_assign", {
        itemId: "555",
        columnId: "people",
        userIds: ["12"],
      }),
    );
    expect(run.answer).toMatchObject({ ok: false, error: expect.stringContaining("changed") });
    expect(mutations(http)).toEqual([]);
    expect(JSON.stringify(run.audit)).toContain("changed while it was open");
  });

  it("changes nothing when it cannot check again after the approval", async () => {
    let reads = 0;
    http = serve(() => {
      reads += 1;
      return data({
        items: reads === 1 ? [{ ...ITEM, column_values: [columnValue("people")] }] : [],
      });
    });
    const run = await withEnv(ENV, () =>
      approvedStandaloneWrite(registerMondayTools, SCOPE, "monday_item_assign", {
        itemId: "555",
        columnId: "people",
        userIds: [],
      }),
    );
    expect(run.answer).toMatchObject({ ok: false, error: expect.stringContaining("could not") });
    expect(mutations(http)).toEqual([]);
  });

  it("records the old value of an approved change", async () => {
    http = serve(json(columnValue("status", { label_id: 1, label: "Done" })));
    const run = await withEnv(ENV, () =>
      approvedStandaloneWrite(registerMondayTools, SCOPE, "monday_item_status_set", {
        itemId: "555",
        columnId: "status",
        labelId: 1,
      }),
    );
    expect(run.answer).toMatchObject({ ok: true, confirmed: true });
    expect(JSON.stringify(run.audit)).toContain('"label":"Working on it"');
    expect(run.chain.ok).toBe(true);
  });
});
