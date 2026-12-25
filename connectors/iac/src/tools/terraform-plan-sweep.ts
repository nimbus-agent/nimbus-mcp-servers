/** Removes saved plans nobody applied: a plan file can hold secret values. */

import { lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { getConnectorMode } from "../../../../shared/connector-mode.ts";
import {
  DESTROY_PLAN_NAME,
  PLAN_NAME,
  planDirBase,
  REFRESH_PLAN_NAME,
} from "./terraform-plan-files.ts";

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PLAN_NAMES: readonly string[] = [PLAN_NAME, DESTROY_PLAN_NAME, REFRESH_PLAN_NAME];

/** One folder this connector made (a plan id, holding nothing but plan files), old enough to go. */
async function isOldPlanFolder(dir: string, now: number): Promise<boolean> {
  const st = await lstat(dir);
  if (!st.isDirectory() || now - st.mtimeMs < MAX_AGE_MS) return false;
  for (const name of await readdir(dir)) {
    const file = await lstat(join(dir, name));
    if (!PLAN_NAMES.includes(name) || !file.isFile() || now - file.mtimeMs < MAX_AGE_MS) {
      return false;
    }
  }
  return true;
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
      if (await isOldPlanFolder(dir, now)) await rm(dir, { recursive: true, force: true });
    } catch {
      // Left for the next sweep.
    }
  }
}
