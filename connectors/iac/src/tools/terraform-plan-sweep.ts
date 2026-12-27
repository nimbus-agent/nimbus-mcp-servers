/** Removes saved plans nobody applied: a plan file can hold secret values. */

import { lstat, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { getConnectorMode } from "../../../../shared/connector-mode.ts";
import {
  DESTROY_PLAN_NAME,
  PLAN_NAME,
  planDirBase,
  REFRESH_PLAN_NAME,
} from "./terraform-plan-files.ts";

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PLAN_NAMES: ReadonlySet<string> = new Set([PLAN_NAME, DESTROY_PLAN_NAME, REFRESH_PLAN_NAME]);

/**
 * The files of one folder this connector made (a plan id, holding nothing but plan files), when all
 * of it is old enough to go; `undefined` for any other folder.
 */
async function oldPlanFiles(dir: string, now: number): Promise<string[] | undefined> {
  const st = await lstat(dir);
  if (!st.isDirectory() || now - st.mtimeMs < MAX_AGE_MS) return undefined;
  const names = await readdir(dir);
  for (const name of names) {
    const file = await lstat(join(dir, name));
    if (!PLAN_NAMES.has(name) || !file.isFile() || now - file.mtimeMs < MAX_AGE_MS) {
      return undefined;
    }
  }
  return names;
}

/**
 * Best effort, and only outside the gateway, which owns the lifetime of the folders it hands out.
 * A folder that is not exactly what `terraformPlan` makes is left alone.
 */
export async function sweepOldPlans(now: number = Date.now()): Promise<void> {
  if (getConnectorMode() === "gateway") return;
  let base: string;
  let names: string[];
  try {
    base = await planDirBase();
    names = await readdir(base);
  } catch {
    return;
  }
  for (const name of names.filter((n) => /^[0-9a-f]{32}$/.test(n))) {
    const dir = join(base, name);
    try {
      const files = await oldPlanFiles(dir, now);
      if (files === undefined) continue;
      for (const file of files) await unlink(join(dir, file));
      // Not recursive: a file that appeared since the check makes this fail, and stays.
      await rmdir(dir);
    } catch {
      // Left for the next sweep.
    }
  }
}
