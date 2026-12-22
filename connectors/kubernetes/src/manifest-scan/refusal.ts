/** How the manifest scan refuses: the message, and the place in the manifest it names. */

export const PLAIN_KEY = /^[A-Za-z][A-Za-z0-9_./-]*$/;
const KEY_ECHO_LENGTH = 40;

/**
 * A fixed-message refusal: the rule, the document and the line, never manifest text (a Secret value
 * that starts with `@` was once echoed). The only text that may follow is a KEY NAME, passed by the
 * two callers that have just checked it is a plain key at column 0 or directly under metadata.
 */
export function refuse(why: string, where: Where, key?: string): never {
  const at = `document ${String(where.doc)}, line ${String(where.line)}`;
  const named =
    key !== undefined && key.length <= KEY_ECHO_LENGTH && PLAIN_KEY.test(key)
      ? ` (key ${key})`
      : "";
  throw new Error(`manifest refused (${at}): ${why}${named}`);
}

export interface Where {
  readonly doc: number;
  readonly line: number;
}
