/** A fake `fetch` answering as monday.com does, with recorded-shape replies. */

import {
  type FetchStub,
  type RecordedRequest,
  type StubReply,
  stubFetch,
} from "../../../scripts/connector-tool-harness.ts";

export const TOKEN = "monday-fake-token-value";
export const ENV = { MONDAY_API_TOKEN: TOKEN };

export interface Sent {
  readonly query: string;
  readonly variables: Record<string, unknown>;
}

export function sent(request: RecordedRequest): Sent {
  return JSON.parse(request.body ?? "") as Sent;
}

export function data(value: unknown): string {
  return JSON.stringify({ data: value, account_id: 1 });
}

export function errors(list: unknown[], over: Record<string, unknown> = {}): string {
  return JSON.stringify({ errors: list, account_id: 1, ...over });
}

export const LABELS = [
  { id: 0, label: "Working on it", index: 0, is_done: false },
  { id: 1, label: "Done", index: 1, is_done: true },
  { id: 7, label: "Old", index: 2, is_done: false, is_deactivated: true },
];

const TITLES: Record<string, string> = {
  status: "Status",
  text: "Notes",
  long: "Details",
  date4: "Due date",
  people: "Owner",
};

/** A column value as `items { column_values }` answers it. */
export function columnValue(id: string, over: Record<string, unknown> = {}) {
  const types: Record<string, string> = { long: "long_text", date4: "date" };
  const type = types[id] ?? id;
  return {
    id,
    type,
    text: null,
    value: null,
    column: {
      title: TITLES[id],
      settings: type === "status" ? { type: "status", labels: LABELS } : {},
    },
    ...over,
  };
}

export const BEFORE_COLUMNS: Record<string, Record<string, unknown>> = {
  status: columnValue("status", { label_id: 0, label: "Working on it", text: "Working on it" }),
  text: columnValue("text", { text: "old note", value: '"old note"' }),
  long: columnValue("long", { text: "old details" }),
  date4: columnValue("date4", { text: "2027-01-02", value: '{"date":"2027-01-02"}' }),
  people: columnValue("people", {
    text: "Ada, Platform",
    persons_and_teams: [
      { id: 11, kind: "person" },
      { id: 99, kind: "team" },
    ],
  }),
};

export const ITEM = { id: "555", name: "Fix checkout", board: { id: "42", name: "Delivery" } };

/** The reply to a write's read of the item, holding the one column asked for. */
export function beforeReply(request: RecordedRequest): string {
  const ids = sent(request).variables["columnIds"] as string[];
  const columns = ids.flatMap((id) => (BEFORE_COLUMNS[id] ? [BEFORE_COLUMNS[id]] : []));
  return data({ items: [{ ...ITEM, column_values: columns }] });
}

/** monday with item 555: reads answer it, and a mutation answers `written`. */
export function monday(
  written: (request: RecordedRequest) => StubReply | undefined,
): (request: RecordedRequest) => StubReply | undefined {
  return (request) =>
    sent(request).query.includes("mutation") ? written(request) : beforeReply(request);
}

export function serve(
  reply: StubReply | ((request: RecordedRequest) => StubReply | undefined),
): FetchStub {
  return stubFetch(reply);
}
