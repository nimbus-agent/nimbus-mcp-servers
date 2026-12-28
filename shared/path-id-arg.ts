/** The argument schema for an id that goes into a URL path. */

import { z } from "zod";

/**
 * 1 to 128 letters, digits, `.`, `_` or `-`, and never `.` or `..` (a URL parser collapses those out
 * of the path).
 */
export const pathIdArg = z
  .string()
  .regex(/^(?!\.{1,2}$)[A-Za-z0-9._-]{1,128}$/, "letters, digits, '.', '_' and '-' only");
