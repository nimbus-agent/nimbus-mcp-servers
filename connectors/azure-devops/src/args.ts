/** Argument shapes the tools share. */

import { z } from "zod";
import { isLine, isLongText, isProjectName, isTypeName } from "./names.ts";

const MAX_INT = 2_147_483_647;
const MAX_LONG_TEXT = 32_000;
/** One sign-in address, and nothing that could make it two or a name with an address. */
const ADDRESS = /^[^\s<>@,;"()\\]{1,128}@[^\s<>@,;"()\\]{1,128}$/;

const ONE_LINE = "one line that is not blank, without control characters";
const PLAIN_TEXT = "no control characters but tabs and line breaks";

export const ticketIdSchema = z.number().int().min(1).max(MAX_INT);
export const revisionSchema = z.number().int().min(1).max(MAX_INT);
export const titleSchema = z.string().max(255).refine(isLine, ONE_LINE);
export const stateSchema = z.string().max(128).refine(isLine, ONE_LINE);
export const projectSchema = z.string().refine(isProjectName, "a project's name");
export const typeSchema = z.string().refine(isTypeName, "a ticket type's name");
export const descriptionSchema = z.string().max(MAX_LONG_TEXT).refine(isLongText, PLAIN_TEXT);
export const commentSchema = descriptionSchema.refine((s) => s.trim() !== "", "not blank");
export const formatSchema = z.enum(["markdown", "html"]);
export const assigneeSchema = z
  .string()
  .refine((s) => s === "" || (ADDRESS.test(s) && isLine(s)), 'one sign-in address, or ""');

export type TextFormat = z.infer<typeof formatSchema>;

interface Described {
  readonly description?: string | undefined;
  readonly format?: TextFormat | undefined;
}

/** A format alone would change how the present text is read, without anybody having asked for it. */
export function formatRefusal({ description, format }: Described): string | undefined {
  if (format === undefined || description !== undefined) return undefined;
  return "format is only for a description, and none is given; nothing was changed";
}

export function updateRefusal(args: Described & { readonly title?: string | undefined }) {
  if (args.title === undefined && args.description === undefined && args.format === undefined) {
    return "give a title, a description or both; nothing was changed";
  }
  return formatRefusal(args);
}
