/** Planning a manifest apply: the dry run and diff an approval is bound to, and its hash. */

import { createHash, timingSafeEqual } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runCliCode } from "../../../../shared/run-cli-json.ts";
import {
  compareCodeUnits,
  diffSha256,
  planDiff,
  RESOURCE_PREFIX,
  unpackKubeJson,
} from "../manifest-diff.ts";
import { type ScannedObject, scanNamespacedManifest } from "../manifest-scan.ts";
import { kubectlBase } from "./kubectl.ts";

/** A manifest may be at most this many UTF-8 bytes (the schema's character cap is a floor of it). */
export const MANIFEST_MAX_BYTES = 262_144;

/** The diff in a plan reply; the owner approves what the preview shows, so a bigger one is refused. */
const DIFF_MAX_BYTES = 65_536;

/** The whole plan reply, which the gateway refuses above this size. */
export const PLAN_REPLY_MAX_BYTES = 262_144;

/** Domain separator of the plan hash (see {@link planHash}). */
const PLAN_HASH_DOMAIN = "nimbus-k8s-manifest-v2";

const MISMATCH = "manifest does not match the approved hash";

export const CLUSTER_CHANGED = "the cluster changed since the plan was approved";

interface ManifestInput {
  readonly namespace: string;
  readonly manifest: string;
}

/**
 * The checks every manifest tool makes before it touches a file or a process, in this order: size
 * in UTF-8 bytes, then the namespaced-subset scan (manifest-scan.ts). Throws a fixed message.
 */
export function checkedManifest(p: ManifestInput): { bytes: Buffer; scanned: ScannedObject[] } {
  const bytes = Buffer.from(p.manifest, "utf8");
  if (bytes.length > MANIFEST_MAX_BYTES) {
    throw new Error(`manifest is larger than ${String(MANIFEST_MAX_BYTES)} bytes`);
  }
  return { bytes, scanned: scanNamespacedManifest(p.manifest, p.namespace) };
}

/**
 * The plan hash (v2): sha256 of the domain, the EFFECTIVE context, the namespace and the exact
 * manifest text, newline-separated. The context and namespace are in it, so an approved plan
 * cannot be replayed on another cluster or in another namespace. v1 (no context) is retired.
 */
export function planHash(context: string, namespace: string, manifest: string): string {
  return createHash("sha256")
    .update([PLAN_HASH_DOMAIN, context, namespace, manifest].join("\n"), "utf8")
    .digest("hex");
}

/** Constant-time equality of two lowercase-hex digests (equal length is checked first). */
export function sameHex(a: string, b: string): boolean {
  const want = Buffer.from(a, "hex");
  const have = Buffer.from(b, "hex");
  return want.length === have.length && timingSafeEqual(want, have);
}

/** The apply's own check: the manifest must hash, under this context, to what was approved. */
export function assertApprovedHash(
  context: string,
  p: ManifestInput & { readonly planSha256: string },
) {
  if (!sameHex(p.planSha256, planHash(context, p.namespace, p.manifest))) {
    throw new Error(MISMATCH);
  }
}

export function refusalOf(check: () => unknown): string | undefined {
  try {
    check();
    return undefined;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * kubectl's failure as an error. A Secret in the manifest means kubectl's stderr may quote its
 * data (an invalid value is often echoed), so the snippet is withheld whenever one is present.
 */
export function kubectlFailure(
  label: string,
  code: number,
  stderr: string,
  scanned: readonly ScannedObject[],
): Error {
  const detail = scanned.some((o) => o.kind === "Secret")
    ? "(stderr withheld: the manifest holds a Secret)"
    : stderr.slice(0, 500);
  return new Error(`${label} exited ${String(code)}: ${detail}`);
}

/** What a plan's `diff` holds in place of kubectl's when the manifest holds a Secret. */
export const SECRET_DIFF_WITHHELD = "(diff withheld: the manifest holds a Secret)";

/** The sorted `<prefix>/<name>` list the scan expects kubectl to report. */
function expectedNames(scanned: readonly ScannedObject[]): string[] {
  return scanned
    .map((o) => `${RESOURCE_PREFIX[o.kind] ?? o.kind}/${o.name}`)
    .sort(compareCodeUnits);
}

/**
 * Defence in depth behind the scanner: what kubectl itself reports (`-o name`) must be, as a
 * multiset, exactly what the scan read. A document kubectl reads differently (a List flattened into
 * its items, a kind the scan mis-paired) shows up here as a different set, before the diff and
 * before the real apply. Names only, so the message is safe to show.
 */
export function assertSameObjects(
  reported: readonly string[],
  scanned: readonly ScannedObject[],
  when: string,
): void {
  const have = [...reported].sort(compareCodeUnits);
  const want = expectedNames(scanned);
  if (have.length !== want.length || have.some((n, i) => n !== want[i])) {
    throw new Error(
      `kubectl ${when} reported different objects than the manifest scan (kubectl: ${have.join(", ")}; scan: ${want.join(", ")})`,
    );
  }
}

/** Write the manifest into the call's private scratch directory: exclusive create, owner-only. */
export async function writeManifestFile(dir: string, bytes: Buffer): Promise<string> {
  const file = join(dir, "manifest.yaml");
  await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
  return file;
}

/** Parse a kubectl `-o json` reply; an unparsable one is an error that never echoes the text (it may hold a Secret). */
function parseKubeReply(stdout: string, what: string): unknown {
  const trimmed = stdout.trim();
  if (trimmed === "") return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    throw new Error(`kubectl ${what} returned invalid JSON`);
  }
}

/** What the plan computes, and what the apply recomputes to compare. */
export interface Computed {
  readonly objects: string[];
  /** The diff as the reply shows it (withheld when the manifest holds a Secret). */
  readonly diff: string;
  readonly hasDifferences: boolean;
  readonly diffSha256: string;
}

/**
 * The plan: a server-side dry run (`-o json`, the objects as the API server would admit them,
 * cross-checked against the scan), one `kubectl get` of the same objects as they are now
 * (`--ignore-not-found`), and the built-in diff of the two (manifest-diff.ts). Changes nothing.
 */
export async function computePlan(
  kube: { readonly KUBECONFIG: string },
  context: string,
  ns: string,
  file: string,
  scanned: readonly ScannedObject[],
): Promise<Computed> {
  const base = kubectlBase(context);
  const dry = await runCliCode(
    [
      ...base,
      "apply",
      "--server-side",
      "--dry-run=server",
      "--field-manager=nimbus",
      "-n",
      ns,
      "-f",
      file,
      "-o",
      "json",
    ],
    kube,
  );
  if (dry.code !== 0) throw kubectlFailure("kubectl", dry.code, dry.stderr, scanned);
  const planned = unpackKubeJson(parseKubeReply(dry.stdout, "dry run"));
  const objects = [...planned.keys()];
  assertSameObjects(objects, scanned, "dry run");

  const names = [...new Set(expectedNames(scanned))];
  const get = await runCliCode(
    [...base, "get", ...names, "-n", ns, "-o", "json", "--ignore-not-found"],
    kube,
  );
  if (get.code !== 0) throw kubectlFailure("kubectl get", get.code, get.stderr, scanned);
  const live = unpackKubeJson(parseKubeReply(get.stdout, "get"));

  const full = planDiff(planned, live);
  if (Buffer.byteLength(full, "utf8") > DIFF_MAX_BYTES) {
    throw new Error(`diff too large (over ${String(DIFF_MAX_BYTES)} bytes)`);
  }
  // A Secret's plaintext can sit in either side of the diff, so with a Secret in the manifest its
  // part of the diff is withheld: the reply's diff is a fixed marker line, then the diff of every
  // object that is NOT a Secret. The hash covers that text, so the apply's re-diff still sees a
  // change to any other object (stated bound: it cannot see a change to a Secret).
  const holdsSecret = scanned.some((o) => o.kind === "Secret");
  const diff = holdsSecret
    ? `${SECRET_DIFF_WITHHELD}
${planDiff(withoutSecrets(planned), withoutSecrets(live))}`
    : full;
  return { objects, diff, hasDifferences: full !== "", diffSha256: diffSha256(diff) };
}

/** `objects` without its Secrets (keyed `<RESOURCE_PREFIX.Secret>/<name>`). */
function withoutSecrets<V>(objects: ReadonlyMap<string, V>): Map<string, V> {
  const secret = `${RESOURCE_PREFIX["Secret"] ?? "secret"}/`;
  return new Map([...objects].filter(([key]) => !key.startsWith(secret)));
}

export function objectLines(stdout: string): string[] {
  return stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
}
