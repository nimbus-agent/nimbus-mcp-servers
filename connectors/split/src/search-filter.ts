import { asObjectish, makeQueryFilter, stringField } from "../../../shared/search-filter.ts";
import { stringOrNamedTagsText } from "../../../shared/string-or-named-tags.ts";

function fieldsOf(item: unknown): readonly string[] | null {
  const row = asObjectish(item);
  if (row === undefined) {
    return null;
  }
  return [stringField(row, "name"), stringField(row, "description"), stringOrNamedTagsText(row)];
}

/** Case-insensitive substring match over a split's name, description and tag names. */
export const filterSplits = makeQueryFilter(fieldsOf);
