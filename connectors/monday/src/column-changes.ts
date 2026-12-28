/**
 * The three writes to a column: each reads the item first, refuses what monday would get wrong or
 * silently drop, and checks afterwards that the column holds what was sent.
 */

import { listOrEmpty } from "../../../shared/json-reply.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { mondayRead, mondayWrite, type Variables } from "./client.ts";
import { CHANGE_SIMPLE_VALUE, CHANGE_VALUE, ITEM_BEFORE } from "./queries.ts";
import { parsed, type StatusLabel, shapeColumnValue } from "./shapes.ts";

const MAX_LONG_TEXT = 2000;
const DATE_VALUE = /^(\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}:\d{2}))?$/;

type Column = Record<string, unknown>;

interface Target {
  readonly itemId: string;
  readonly columnId: string;
}

/** The item as it is, and the one column a write is about. */
interface Current {
  readonly itemName: string;
  readonly board: { readonly id: string; readonly name: string };
  readonly column: Column;
}

/** One change, checked and ready: what is there now, what it becomes, and how to send it. */
export interface ColumnChange {
  readonly target: Target;
  readonly current: Current;
  readonly becomes: unknown;
  readonly send: () => Promise<Record<string, unknown>>;
  /** Whether the column, as monday answered after the write, holds what was sent. */
  readonly holds: (after: Column) => boolean;
}

/** The item's name is written like a column, but is not among `column_values`. */
function nameColumn(name: unknown): Column {
  return { id: "name", title: "Name", type: "name", text: name };
}

async function readCurrent({ itemId, columnId }: Target): Promise<Current> {
  const data = await mondayRead(ITEM_BEFORE, { ids: [itemId], columnIds: [columnId] });
  const item = asRecord(listOrEmpty(data["items"])[0]);
  const board = asRecord(item?.["board"]);
  if (item === undefined || board === undefined) {
    throw new Error(`monday.com: no item ${itemId} that this token can see`);
  }
  const found = listOrEmpty(item["column_values"]).find((c) => asRecord(c)?.["id"] === columnId);
  if (columnId !== "name" && found === undefined) {
    throw new Error(`monday.com: item ${itemId} has no column "${columnId}"`);
  }
  return {
    itemName: String(item["name"]),
    board: { id: String(board["id"]), name: String(board["name"]) },
    column: columnId === "name" ? nameColumn(item["name"]) : shapeColumnValue(found),
  };
}

function requireType(column: Column, types: readonly string[]): string {
  const type = String(column["type"]);
  if (types.includes(type)) return type;
  throw new Error(
    `monday.com: column "${String(column["id"])}" is a ${type} column, not ${types.join(" or ")}; nothing was changed`,
  );
}

function sender(query: string, field: string, target: Target, current: Current, value: unknown) {
  const variables: Variables = {
    boardId: current.board.id,
    itemId: target.itemId,
    columnId: target.columnId,
    value,
  };
  return () => mondayWrite(query, variables, field, true);
}

function simpleSender(target: Target, current: Current, value: string) {
  return sender(CHANGE_SIMPLE_VALUE, "change_simple_column_value", target, current, value);
}

function jsonSender(target: Target, current: Current, value: unknown) {
  return sender(CHANGE_VALUE, "change_column_value", target, current, JSON.stringify(value));
}

/** The text a write of this type must satisfy, or why it cannot be sent. */
function valueRefusal(type: string, value: string): string | undefined {
  if (type === "name" && (value.length === 0 || value.length > 255)) {
    return "an item name is 1 to 255 characters";
  }
  if (type === "long_text" && value.length > MAX_LONG_TEXT) {
    return `a long text column holds at most ${String(MAX_LONG_TEXT)} characters`;
  }
  if (type === "date" && value !== "" && !DATE_VALUE.test(value)) {
    return 'a date is "YYYY-MM-DD" or "YYYY-MM-DD HH:MM:SS" (UTC), or "" to empty it';
  }
  return undefined;
}

const normalized = (text: unknown): string =>
  (typeof text === "string" ? text : "").replaceAll("\r\n", "\n").trim();

/** A date is compared with the raw value: `date` and `time` are turned into the user's time zone. */
function holdsDate(after: Column, value: string): boolean {
  const raw = asRecord(parsed(after["value"]));
  const sent = DATE_VALUE.exec(value);
  if (sent === null) return (raw?.["date"] ?? "") === "";
  return raw?.["date"] === sent[1] && (sent[2] === undefined || raw?.["time"] === sent[2]);
}

export async function planUpdate(args: Target & { value: string }): Promise<ColumnChange> {
  const current = await readCurrent(args);
  const type = requireType(current.column, ["name", "text", "long_text", "date"]);
  const refusal = valueRefusal(type, args.value);
  if (refusal !== undefined) throw new Error(`monday.com: ${refusal}; nothing was changed`);
  return {
    target: args,
    current,
    becomes: args.value,
    send: simpleSender(args, current, args.value),
    holds: (after) =>
      type === "date"
        ? holdsDate(after, args.value)
        : normalized(after["text"]) === normalized(args.value),
  };
}

function findLabel(column: Column, labelId: number): StatusLabel {
  const labels = listOrEmpty(column["labels"]) as StatusLabel[];
  const usable = labels.filter((l) => !l.deactivated);
  const found = usable.find((l) => l.label_id === labelId);
  if (found !== undefined) return found;
  const offered = usable.map((l) => `${String(l.label_id)} "${l.label}"`).join(", ");
  throw new Error(
    `monday.com: column "${String(column["id"])}" has no label with id ${String(labelId)}; its labels: ${offered || "none"}. Nothing was changed`,
  );
}

/** A rollup status column answers with counts per label instead of one label. */
function holdsLabel(after: Column, labelId: number): boolean {
  if (after["label_id"] === labelId) return true;
  const counts = listOrEmpty(after["battery_value"]);
  return counts.length === 1 && String(asRecord(counts[0])?.["key"]) === String(labelId);
}

export async function planStatus(args: Target & { labelId: number }): Promise<ColumnChange> {
  const current = await readCurrent(args);
  requireType(current.column, ["status"]);
  const label = findLabel(current.column, args.labelId);
  return {
    target: args,
    current,
    becomes: { label_id: label.label_id, label: label.label },
    send: jsonSender(args, current, { index: label.label_id }),
    holds: (after) => holdsLabel(after, label.label_id),
  };
}

export interface Assignee {
  readonly id: number;
  readonly kind: "person" | "team";
}

const assigneeKeys = (entries: unknown[]): string =>
  entries
    .map((e) => `${String(asRecord(e)?.["kind"])}:${String(asRecord(e)?.["id"])}`)
    .sort((a, b) => a.localeCompare(b))
    .join(",");

export async function planAssign(
  args: Target & { assignees: readonly Assignee[] },
): Promise<ColumnChange> {
  const current = await readCurrent(args);
  requireType(current.column, ["people"]);
  const everyone = [...args.assignees];
  // An empty list is cleared with an empty string, which is what monday documents for it.
  const send =
    everyone.length === 0
      ? simpleSender(args, current, "")
      : jsonSender(args, current, { personsAndTeams: everyone });
  return {
    target: args,
    current,
    becomes: everyone.length === 0 ? "nobody" : everyone,
    send,
    holds: (after) =>
      assigneeKeys(listOrEmpty(after["persons_and_teams"])) === assigneeKeys(everyone),
  };
}

/** The column without a status column's label list, which is not part of what is there now. */
function held(column: Column): Column {
  const { labels: _labels, ...rest } = column;
  return rest;
}

/** What the write replaces: recorded in the audit log, and shown in the approval prompt. */
export function beforeState(change: ColumnChange): Record<string, unknown> {
  const { current, target } = change;
  return {
    item: { id: target.itemId, name: current.itemName },
    board: current.board,
    column: held(current.column),
  };
}

export function promptSummary(change: ColumnChange): Record<string, unknown> {
  return { ...beforeState(change), becomes: change.becomes };
}

/** Sends the change and reports the column before and after. */
export async function applyChange(change: ColumnChange): Promise<Record<string, unknown>> {
  const { target, current } = change;
  const item = await change.send();
  const written = listOrEmpty(item["column_values"]).find(
    (c) => asRecord(c)?.["id"] === target.columnId,
  );
  const after =
    target.columnId === "name" ? nameColumn(item["name"]) : shapeColumnValue(written ?? {});
  // An answer without the column shows nothing, also when the column was to be emptied.
  const shown = target.columnId === "name" || written !== undefined;
  const confirmed = shown && change.holds(after);
  return {
    ok: true,
    item_id: target.itemId,
    column_id: target.columnId,
    before: held(current.column),
    after,
    confirmed,
    ...(confirmed
      ? {}
      : {
          note: "monday.com accepted the change but its answer does not show it. A rolled-up cell on a parent item of a multi-level board cannot be written.",
        }),
  };
}
