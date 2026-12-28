/** monday's replies as the tools return them: its own field names, long text cut. */

import { capText } from "../../../shared/cap-text.ts";
import { capped } from "../../../shared/capped-list.ts";
import { listOrEmpty, pick } from "../../../shared/json-reply.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import { jsonOrUndefined } from "../../../shared/send-change.ts";

const MAX_TEXT = 16_384;
const MAX_SUBITEMS = 200;

export interface StatusLabel {
  readonly label_id: number;
  readonly label: string;
  readonly is_done: boolean;
  readonly deactivated: boolean;
}

/** monday sends JSON members either parsed or as a string of JSON. */
export function parsed(value: unknown): unknown {
  return typeof value === "string" ? jsonOrUndefined(value) : value;
}

/** A member monday documents as text. Anything else is shown as its JSON, never [object Object]. */
export function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  // JSON has no way to write Infinity, which is what a number as large as 1e400 is read as.
  return typeof value === "number" ? String(value) : JSON.stringify(value);
}

/** The labels of a status column. `label_id` is what a write takes, not the display position. */
export function statusLabels(settings: unknown): StatusLabel[] {
  return listOrEmpty(asRecord(parsed(settings))?.["labels"]).flatMap((raw) => {
    const label = asRecord(raw);
    const id = label?.["id"];
    if (typeof id !== "number") return [];
    return [
      {
        label_id: id,
        label: textOf(label?.["label"] ?? ""),
        is_done: label?.["is_done"] === true,
        deactivated: label?.["is_deactivated"] === true,
      },
    ];
  });
}

const VALUE_FIELDS = [
  "label_id",
  "label",
  "is_done",
  "battery_value",
  "persons_and_teams",
  "date",
  "time",
  "from",
  "to",
] as const;

/** One column of one item: what it is called, what it holds, and a status column's labels. */
export function shapeColumnValue(raw: unknown): Record<string, unknown> {
  const value = asRecord(raw) ?? {};
  const column = asRecord(value["column"]);
  const json = value["value"];
  const tooBig = typeof json === "string" && json.length > MAX_TEXT;
  return {
    id: value["id"],
    ...(column === undefined ? {} : { title: column["title"] }),
    type: value["type"],
    text: capText(value["text"], MAX_TEXT) ?? null,
    value: tooBig ? capText(json, MAX_TEXT) : (parsed(json) ?? null),
    ...pick(value, VALUE_FIELDS),
    ...(value["type"] === "status" && column !== undefined
      ? { labels: statusLabels(column["settings"]) }
      : {}),
  };
}

export function shapeBoard(raw: unknown): Record<string, unknown> {
  const board = asRecord(raw) ?? {};
  return {
    ...pick(board, [
      "id",
      "name",
      "state",
      "board_kind",
      "type",
      "hierarchy_type",
      "url",
      "items_count",
    ]),
    description: capText(board["description"], MAX_TEXT) ?? null,
  };
}

function shapeColumn(raw: unknown): Record<string, unknown> {
  const column = asRecord(raw) ?? {};
  const description = capText(column["description"]);
  return {
    ...pick(column, ["id", "title", "type"]),
    ...(description === undefined ? {} : { description }),
    ...(column["type"] === "status" ? { labels: statusLabels(column["settings"]) } : {}),
  };
}

const live = (raw: unknown): boolean => asRecord(raw)?.["archived"] !== true;

/** A board with what a write or a sync needs to read its items. */
export function shapeBoardDetail(raw: unknown): Record<string, unknown> {
  const board = asRecord(raw) ?? {};
  return {
    ...shapeBoard(board),
    groups: listOrEmpty(board["groups"])
      .filter(live)
      .map((g) => pick(g, ["id", "title"])),
    columns: listOrEmpty(board["columns"]).filter(live).map(shapeColumn),
  };
}

export function shapeItemRow(raw: unknown): Record<string, unknown> {
  return pick(raw, [
    "id",
    "name",
    "url",
    "state",
    "created_at",
    "updated_at",
    "board",
    "group",
    "parent_item",
  ]);
}

function shapeComment(raw: unknown): Record<string, unknown> {
  const comment = asRecord(raw) ?? {};
  return {
    ...pick(comment, ["id", "created_at", "creator"]),
    text: capText(comment["text_body"], MAX_TEXT) ?? null,
  };
}

export function shapeItem(raw: unknown): Record<string, unknown> {
  const item = asRecord(raw) ?? {};
  const subitems = listOrEmpty(item["subitems"]).map((s) => ({
    id: asRecord(s)?.["id"],
    board_id: asRecord(asRecord(s)?.["board"])?.["id"],
  }));
  return {
    ...shapeItemRow(item),
    creator: item["creator"] ?? null,
    ...capped("subitems", subitems, MAX_SUBITEMS),
    columns: listOrEmpty(item["column_values"]).map(shapeColumnValue),
    comments: listOrEmpty(item["updates"]).map(shapeComment),
  };
}
