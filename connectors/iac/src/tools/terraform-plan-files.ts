/** Saved Terraform plan files: their names, where they may live, and the hash an apply is bound to. */

import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { basename, isAbsolute, relative, sep } from "node:path";
import { z } from "zod";
import { cliArg } from "../../../../shared/cli-json-kit.ts";

/** A saved plan file is read whole (to hash it), so it is bounded. */
const PLAN_FILE_MAX_BYTES = 64 * 1024 * 1024;

/**
 * A saved plan file path. `cliArg` refuses a leading `-` and control characters, and caps the
 * length at 1024 characters (the repo-wide CLI argument bound, which `cli-argument-guards.test.ts`
 * pins), a little under the 4096 the plan first named: a plan path under NIMBUS_IAC_PLAN_DIR is
 * far shorter.
 */
export const planFileArg = cliArg;

export const sha256Hex = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "must be a lower-case SHA-256 hex digest");

export function sha256Of(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** The file names a plan is saved under: the KIND of plan is its name (apply vs destroy). */
export const PLAN_NAME = "plan.tfplan";

export const DESTROY_PLAN_NAME = "destroy.tfplan";

export const REFRESH_PLAN_NAME = "refresh.tfplan";

/**
 * Why a plan file path is refused before the disk is touched (shared with refuseBefore): not
 * absolute, a Windows device or UNC form (a leading backslash, which covers the
 * long-path, device and host forms; on win32 also two forward slashes), or not one of the file
 * names allowed (apply takes only plan.tfplan, destroy only destroy.tfplan).
 */
export function planFilePathProblem(
  planFile: string,
  names: readonly string[],
): string | undefined {
  if (planFile.startsWith("\\") || (process.platform === "win32" && planFile.startsWith("//"))) {
    return "planFile must not be a device or network path";
  }
  if (!isAbsolute(planFile)) return "planFile must be an absolute path";
  if (!names.includes(basename(planFile))) {
    return `planFile must be named ${names.join(" or ")}`;
  }
  return undefined;
}

/**
 * Check a plan file and return its REAL path, which is what is hashed and handed to terraform.
 *
 * It must be a regular, non-linked file of a sane size that lies strictly inside the real
 * NIMBUS_IAC_PLAN_DIR (a symlinked parent directory, or a sibling whose name merely starts with
 * the plan dir's, is outside). NO copy is made. Making that directory read-only to everyone but the
 * gateway between approval and apply is the gateway's job; this connector can only narrow the
 * window, not close it (README: stated bound).
 */
export async function resolvePlanFile(planFile: string, names: readonly string[]): Promise<string> {
  const problem = planFilePathProblem(planFile, names);
  if (problem !== undefined) throw new Error(problem);
  const base = await planDirBase();
  let st: Awaited<ReturnType<typeof lstat>>;
  try {
    st = await lstat(planFile);
  } catch {
    throw new Error("planFile does not exist");
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error("planFile must be a regular file, not a link");
  }
  if (st.size > PLAN_FILE_MAX_BYTES) {
    throw new Error("planFile is too large");
  }
  const realBase = await realpath(base);
  const real = await realpath(planFile);
  const rel = relative(realBase, real);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`planFile must be inside ${IAC_PLAN_DIR_ENV}`);
  }
  return real;
}

/** The directory plan files live under: absolute, an existing real directory. */
export const IAC_PLAN_DIR_ENV = "NIMBUS_IAC_PLAN_DIR";

export async function planDirBase(): Promise<string> {
  const configured = process.env[IAC_PLAN_DIR_ENV]?.trim();
  if (configured === undefined || configured === "") {
    throw new Error(`${IAC_PLAN_DIR_ENV} is not set: a plan needs a directory to be saved in`);
  }
  if (!isAbsolute(configured)) {
    throw new Error(`${IAC_PLAN_DIR_ENV} must be an absolute path`);
  }
  let st: Awaited<ReturnType<typeof lstat>>;
  try {
    st = await lstat(configured);
  } catch {
    throw new Error(`${IAC_PLAN_DIR_ENV} does not name an existing directory`);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`${IAC_PLAN_DIR_ENV} must be a real directory, not a link`);
  }
  return configured;
}
