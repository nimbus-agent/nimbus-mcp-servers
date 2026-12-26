/** Argument shapes the read and write tools share. */

import { z } from "zod";

/** A monday id is digits. It is also the exact value a write scope names. */
export const idSchema = z.string().regex(/^[1-9]\d{0,19}$/, "a monday id: digits only");

export const columnIdSchema = z.string().min(1).max(128);

/** An item or board name: monday takes 1 to 255 characters. */
export const nameSchema = z.string().min(1).max(255);
