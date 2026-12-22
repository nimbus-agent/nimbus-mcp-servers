import {
  asObjectish,
  makeQueryFilter,
  type SearchMatchOptions,
  stringField,
} from "../../../shared/search-filter.ts";
import { stringOrNamedTagsText } from "../../../shared/string-or-named-tags.ts";

export type StackOverflowSearchMatchOptions = SearchMatchOptions;

function ownerName(row: Record<string, unknown>): string {
  const owner = row["owner"];
  if (owner === null || typeof owner !== "object") {
    return "";
  }
  const name = (owner as Record<string, unknown>)["name"];
  return typeof name === "string" ? name : "";
}

function fieldsOf(item: unknown): readonly string[] | null {
  const row = asObjectish(item);
  if (row === undefined) {
    return null;
  }
  return [
    stringField(row, "title"),
    stringField(row, "body"),
    stringField(row, "bodyMarkdown"),
    stringOrNamedTagsText(row),
    ownerName(row),
  ];
}

export const filterStackOverflowQuestions = makeQueryFilter(fieldsOf);
