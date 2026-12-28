import { strings } from "../../../shared/json-reply.ts";
import {
  asObjectish,
  makeQueryFilter,
  type SearchMatchOptions,
  stringField,
} from "../../../shared/search-filter.ts";

export type SonarSearchMatchOptions = SearchMatchOptions;

function fieldsOf(item: unknown): readonly string[] | null {
  const row = asObjectish(item);
  if (row === undefined) {
    return null;
  }
  const tags = strings(row["tags"]);
  return [
    stringField(row, "message"),
    stringField(row, "rule"),
    stringField(row, "component"),
    tags.join(" "),
  ];
}

export const filterSonarIssues = makeQueryFilter(fieldsOf);
