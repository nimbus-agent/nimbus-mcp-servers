/** Snowflake identifiers and literals: validating, quoting and scoping names. */

// Each dot-separated part is an unquoted identifier OR a fully double-quoted token (no embedded ").
const SF_IDENT_PART = /^(?:[A-Za-z_][A-Za-z0-9_$]*|"[^"]+")$/;
export function assertSfIdentifier(name: string, label: string): string {
  const parts = name.split(".");
  for (const part of parts) {
    if (!SF_IDENT_PART.test(part)) {
      throw new Error(`unsafe Snowflake identifier component for ${label}: ${part} in ${name}`);
    }
  }
  return name;
}

// String literals are escaped by doubling single quotes (the only Snowflake literal-injection vector).
export function sfLiteral(v: string): string {
  return `'${v.replaceAll("'", "''")}'`;
}

/** The parts of `db.schema.name`, each already vetted by {@link assertSfIdentifier}. */
export function splitObjectName(object: string): { db: string; schema: string; name: string } {
  // The name is placed in string literals, where Snowflake reads a backslash as an escape.
  if (object.includes("\\")) throw new Error("object must not contain a backslash");
  const parts = assertSfIdentifier(object, "object").split(".");
  const [db, schema, name] = parts;
  if (parts.length !== 3 || db === undefined || schema === undefined || name === undefined) {
    throw new Error("object must be a fully qualified name: database.schema.name");
  }
  return { db, schema, name };
}

/** An identifier part's name as Snowflake stores it: a quoted part verbatim, else upper-cased. */
export function storedName(part: string): string {
  return part.startsWith('"') ? part.slice(1, -1) : part.toUpperCase();
}

/**
 * The write-scope value of an object name: the name as Snowflake resolves it. The dotted name is
 * split respecting double quotes; an unquoted part is upper-cased, a quoted one keeps its exact
 * case with its quotes removed and `""` read as `"`; the parts are joined with `.`. A name that
 * does not parse is returned as written, so it matches only a term that spells it that way.
 */
export function scopeObjectName(name: string): string {
  const parts: string[] = [];
  let i = 0;
  for (;;) {
    const read = name[i] === '"' ? readQuotedPart(name, i) : readBarePart(name, i);
    if (read === undefined) return name;
    parts.push(read.part);
    i = read.next;
    if (i >= name.length) return parts.join(".");
    if (name[i] !== ".") return name;
    i++;
  }
}

/** A part opened by `"` at `start`: its text with `""` read as `"`, and where it ends; undefined if unterminated or empty. */
function readQuotedPart(name: string, start: number): { part: string; next: number } | undefined {
  let i = start + 1;
  let part = "";
  for (;;) {
    const ch = name[i];
    if (ch === undefined) return undefined; // unterminated quote
    i++;
    if (ch !== '"') {
      part += ch;
    } else if (name[i] === '"') {
      part += '"';
      i++;
    } else {
      break;
    }
  }
  return part === "" ? undefined : { part, next: i };
}

/** An unquoted part at `start`: upper-cased, and where it ends; undefined if it is not a plain identifier. */
function readBarePart(name: string, start: number): { part: string; next: number } | undefined {
  let i = start;
  while (i < name.length && name[i] !== "." && name[i] !== '"') i++;
  const raw = name.slice(start, i);
  if (!/^[A-Za-z_][A-Za-z0-9_$]*$/.test(raw)) return undefined;
  return { part: raw.toUpperCase(), next: i };
}
