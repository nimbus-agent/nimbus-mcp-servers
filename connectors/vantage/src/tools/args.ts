/** The Vantage object token, as every tool that takes one validates it. */

import { z } from "zod";

/**
 * A Vantage object token the model hands in (`bdgt_…`, `anmly_…`, `wrkspc_…`, `rprt_…`): letters,
 * digits, `_` and `-` only, so no path separator, dot segment, query or escape reaches the URL.
 * It is still `encodeURIComponent`-encoded where it goes into a path.
 */
export const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;

/** A {@link TOKEN}-shaped schema. */
export const tokenArg = z
  .string()
  .regex(TOKEN, "a Vantage token: letters, digits, '_' and '-' only, 1 to 64 characters");
