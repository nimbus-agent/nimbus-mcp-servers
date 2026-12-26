/**
 * The most one tool result of the standalone server may weigh.
 *
 * A tool that passes an upstream answer on has no say over its size: against a server that
 * answered every request with one 20 MB list, fifteen read tools returned it whole, a result of
 * 136 million characters. No client can use that, so the standalone server refuses to send it
 * (`shared/layer-server.ts`) and says so in words the caller can act on.
 *
 * The limit is a backstop, not a page size. It protects the client; the connector has still read
 * the whole answer into memory by the time the result is weighed.
 */

/** The variable that sets the limit, in UTF-8 bytes. */
export const MAX_RESULT_BYTES_ENV = "NIMBUS_MCP_MAX_RESULT_BYTES";

/**
 * The limit when the variable is unset: 4 MiB, the bound the Nimbus gateway puts on one tool
 * result (`MCP_TOOL_RESULT_MAX_BYTES`). Not a new number: a result over it is one the gateway
 * would refuse too. The signed Readwise extension, which runs on this server, budgets its sync
 * pages at 3 MiB to stay under that same bound.
 */
export const DEFAULT_MAX_RESULT_BYTES = 4 * 1024 * 1024;

/** The smallest limit accepted. Under it, an ordinary error message would not fit. */
export const MIN_MAX_RESULT_BYTES = 1024;

const MIB = 1024 * 1024;

/**
 * Tools that enforce a larger bound of their own, and what a result at that bound can weigh once
 * encoded. A tool here has its allowance in place of the default, so what the tool documents keeps
 * working without a setting. A limit the user set holds for these tools too, lower or higher.
 *
 * - `gdrive_file_download`: `maxBytes` up to 16 MiB, returned as base64 (4/3 of that) or, for a
 *   text file, as a JSON string: twice that when every character is escaped, plus the members
 *   around it. Text that is mostly control characters or not UTF-8 grows more, and near 16 MiB can
 *   be over the allowance.
 * - `onedrive_item_download`: `maxBytes` up to 8 MiB, base64.
 * - `iac_terraform_show_json`: a plan of up to 4 MiB carried as a JSON string, so up to twice
 *   that when every character is escaped.
 *
 * `shared/result-size-limit.test.ts` holds each name to a registered tool and each allowance to
 * the connector's own maximum.
 */
export const OWN_BOUND_RESULT_BYTES: Readonly<Record<string, number>> = {
  gdrive_file_download: 33 * MIB,
  onedrive_item_download: 12 * MIB,
  iac_terraform_show_json: 9 * MIB,
};

/** Plain decimal digits, as `shared/write-budget.ts` reads its own variable. */
const DIGITS = /^\d+$/;

function invalidLimit(raw: string): Error {
  return new Error(
    `${MAX_RESULT_BYTES_ENV}=${JSON.stringify(raw)}: expected a whole number of bytes from ` +
      `${String(MIN_MAX_RESULT_BYTES)} to ${String(Number.MAX_SAFE_INTEGER)}; leave it unset for ` +
      `the default, ${String(DEFAULT_MAX_RESULT_BYTES)}`,
  );
}

/**
 * Parse `NIMBUS_MCP_MAX_RESULT_BYTES`; `undefined` when it is unset. Otherwise plain decimal digits,
 * whitespace around them ignored, from {@link MIN_MAX_RESULT_BYTES} to the largest safe integer.
 *
 * Everything else THROWS, an empty value included, as the write budget's parse does: a limit read
 * with `Number()` would take `Infinity` or a typo as no limit at all. There is no value that
 * switches the limit off; it can be raised to any size.
 */
export function parseMaxResultBytes(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const text = raw.trim();
  if (!DIGITS.test(text)) throw invalidLimit(raw);
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value < MIN_MAX_RESULT_BYTES) throw invalidLimit(raw);
  return value;
}

/** The limit for one tool: the one the user set, else the tool's own allowance, else the default. */
export function limitFor(tool: string, configured: number | undefined): number {
  if (configured !== undefined) return configured;
  // `Object.hasOwn`, not a plain lookup: a tool named `constructor` must not find a prototype member.
  const own = Object.hasOwn(OWN_BOUND_RESULT_BYTES, tool)
    ? OWN_BOUND_RESULT_BYTES[tool]
    : undefined;
  return own ?? DEFAULT_MAX_RESULT_BYTES;
}

/**
 * What a result weighs, in UTF-8 bytes: the text of every text block, plus `structuredContent`
 * as it would be serialised. A result with no `content` array weighs nothing here; what to make
 * of it is the layer's decision.
 */
export function resultBytes(result: {
  readonly content?: unknown;
  readonly structuredContent?: unknown;
}): number {
  let bytes = 0;
  if (Array.isArray(result.content)) {
    for (const block of result.content as readonly unknown[]) {
      const { type, text } = (block ?? {}) as { readonly type?: unknown; readonly text?: unknown };
      if (type === "text" && typeof text === "string") bytes += Buffer.byteLength(text, "utf8");
    }
  }
  if (result.structuredContent !== undefined) {
    bytes += Buffer.byteLength(JSON.stringify(result.structuredContent) ?? "", "utf8");
  }
  return bytes;
}

const grouped = (n: number): string => n.toLocaleString("en-US");

/**
 * What the caller is told in place of a result over the limit. It says the tool RAN: the result
 * is weighed after the tool finished, so for a write the action has happened, and this must not
 * read as a failure to retry.
 */
export function oversizeMessage(tool: string, bytes: number, limit: number): string {
  return (
    `${tool} ran, but its result is ${grouped(bytes)} bytes, over the limit of ${grouped(limit)} ` +
    "for one result, so it was not returned. Ask for less: a smaller limit or page, a filter, " +
    `or a narrower path. ${MAX_RESULT_BYTES_ENV} changes the limit.`
  );
}

/**
 * The same for a result that is itself an error. It does not say the tool ran: the consent kit
 * refuses a write before it runs with such a result, and a write that failed half way has one too.
 */
export function oversizeErrorMessage(tool: string, bytes: number, limit: number): string {
  return (
    `${tool} answered with an error of ${grouped(bytes)} bytes, over the limit of ` +
    `${grouped(limit)} for one result, so its text was not returned. If the tool writes, check ` +
    `whether it did before you try again. ${MAX_RESULT_BYTES_ENV} changes the limit.`
  );
}
