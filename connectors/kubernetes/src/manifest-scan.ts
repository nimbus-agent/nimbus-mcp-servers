/**
 * manifest-scan — a linear, fail-closed reader of the few fields of a Kubernetes manifest that
 * decide WHERE an apply lands: each document's `apiVersion`, `kind`, `metadata.namespace` and
 * `metadata.name`.
 *
 * Why it exists: `k8s_manifest_apply` runs `kubectl apply -n <namespace> -f <file>`. `-n` makes
 * kubectl refuse a namespaced object whose `metadata.namespace` differs (the exact error text is
 * not on the pages read, README bound U) but does nothing against a CLUSTER-scoped kind
 * (ClusterRole, Namespace, a CRD), which `-n` simply ignores. The scope the owner approved is
 * `namespace:<ns>`, so the connector itself must prove every document is a namespaced kind in that
 * namespace, before any prompt and again before any spawn.
 *
 * Why it is not a YAML parser: no YAML library is a dependency of this package, and a hand-written
 * parser would be a second YAML implementation to disagree with kubectl's. kubectl reads the text
 * with go-yaml (YAML 1.1 flavour, sigs.k8s.io/yaml). The only way a SECOND reader stays safe next to
 * the first is to accept a deliberately tiny, boring subset of YAML on which every plausible reader
 * agrees, and to REFUSE everything else. The rule for every line is therefore "if I cannot read it
 * with certainty, throw": a refused manifest costs the caller a rewrite in plain block style, a
 * misread one costs a cluster-scoped write.
 *
 * What is accepted is documented, rule by rule, in `connectors/kubernetes/README.md`. In short:
 *
 *  - printable text only (no tabs, no C0/C1 controls, no BOM, no NEL/LS/PS: go-yaml treats NEL, LS
 *    and PS as line breaks, so a `kind:` hidden after one would be a top-level key to kubectl and
 *    part of a scalar to a reader that only splits on `\n`);
 *  - documents split only on a line that is exactly `---` (an optional ` # comment` is allowed);
 *  - every line at column 0 is `plainKey:` or `plainKey: value`; the three keys read at the top
 *    level (`apiVersion`, `kind`, `metadata`) appear at most once;
 *  - no anchors, aliases, tags, merge keys, `? ` complex keys, flow collections or JSON;
 *  - the four values it interprets are plain or simply quoted scalars with no escapes, and a plain
 *    one that YAML 1.1 would not read as a string (`yes`, `null`, `123`, `1e3`) is refused.
 *
 * Linear: one pass over the lines, no backtracking, no nested data structure.
 */

import { type ScannedObject, scanDocument } from "./manifest-scan/document.ts";
import { splitDocuments } from "./manifest-scan/documents.ts";

export type { ScannedObject } from "./manifest-scan/document.ts";
export { trimTrailingSpaces } from "./manifest-scan/lines.ts";

/**
 * Read `text` as a multi-document Kubernetes manifest and return one entry per object, or throw a
 * fixed-message error naming the rule and the place. Never returns for a manifest it could not read
 * with certainty, and never for one with an object outside `namespace` or off the allowlist.
 */
export function scanNamespacedManifest(text: string, namespace: string): ScannedObject[] {
  const objects: ScannedObject[] = [];
  const docs = splitDocuments(text);
  for (let i = 0; i < docs.length; i++) {
    const object = scanDocument(docs[i] ?? [], i + 1, namespace);
    if (object !== undefined) objects.push(object);
  }
  if (objects.length === 0) throw new Error("manifest refused: it declares no objects");
  return objects;
}
