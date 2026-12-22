/** Scanning one document: the top-level keys and metadata every object must carry. */

import type { DocLine } from "./documents.ts";
import { interpreted, type Lexed, lexLine, skipSpaces, TYPE_TEXT } from "./lines.ts";
import { PLAIN_KEY, refuse, type Where } from "./refusal.ts";

/** One object the manifest declares, as read. */
export interface ScannedObject {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

/**
 * The kinds an apply may carry, each with the apiVersion(s) that name it. Every kind here is
 * NAMESPACED. Pairing the group is what defeats a cluster-scoped CRD named like a core kind: a
 * CustomResourceDefinition may declare `kind: Service` in the group `example.com`, which is a
 * different resource that the bare name would wrongly allow.
 */
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  Deployment: ["apps/v1"],
  StatefulSet: ["apps/v1"],
  DaemonSet: ["apps/v1"],
  ReplicaSet: ["apps/v1"],
  Job: ["batch/v1"],
  CronJob: ["batch/v1"],
  Pod: ["v1"],
  Service: ["v1"],
  ConfigMap: ["v1"],
  Secret: ["v1"],
  PersistentVolumeClaim: ["v1"],
  ServiceAccount: ["v1"],
  Ingress: ["networking.k8s.io/v1"],
  NetworkPolicy: ["networking.k8s.io/v1"],
  Role: ["rbac.authorization.k8s.io/v1"],
  RoleBinding: ["rbac.authorization.k8s.io/v1"],
  HorizontalPodAutoscaler: ["autoscaling/v2", "autoscaling/v1"],
  PodDisruptionBudget: ["policy/v1"],
};
/** A `metadata.name`/`metadata.namespace` value. */
const NAME_TEXT = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
/** A `metadata.name`: a DNS subdomain (lower-case alphanumerics, `-` and `.`, at most 253). */
const DNS_SUBDOMAIN = /^[a-z0-9](?:[-a-z0-9.]{0,251}[a-z0-9])?$/;

/** Everything one document's scan remembers; the phase steps below all read and write this one record. */
interface DocState {
  apiVersion: string | undefined;
  kind: string | undefined;
  sawMetadata: boolean;
  name: string | undefined;
  namespace: string | undefined;
  hasContent: boolean;
  /** Inside a block scalar opened by a key at this column. */
  blockColumn: number | undefined;
  inMetadata: boolean;
  /** Indentation of metadata's direct children. */
  childIndent: number | undefined;
  /** An interpreted value must not continue on a line indented past this column. */
  pendingColumn: number | undefined;
}

/**
 * Phase 1: is this line skipped outright? A block scalar's content is never interpreted (every
 * blank or more-indented line is skipped, and the first line that is not ends it); blank lines and
 * comment lines are skipped.
 */
function isSkipped(st: DocState, indent: number, rest: string): boolean {
  if (st.blockColumn !== undefined) {
    if (rest === "" || indent > st.blockColumn) return true;
    st.blockColumn = undefined;
  }
  return rest === "" || rest.startsWith("#");
}

/** Phase 2: the first content line must be at column 0. */
function noteContent(st: DocState, indent: number, where: Where): void {
  if (!st.hasContent && indent !== 0) {
    refuse("the first line of a document must start at column 0", where);
  }
  st.hasContent = true;
}

/**
 * Phase 3: a plain multi-line value continues on more-indented lines. For the four interpreted
 * values that would make this reader and kubectl read different text, so it is refused.
 */
function checkNoContinuation(st: DocState, indent: number, where: Where): void {
  if (st.pendingColumn === undefined) return;
  if (indent > st.pendingColumn) {
    refuse("kind, apiVersion, metadata.name and metadata.namespace must fit on one line", where);
  }
  st.pendingColumn = undefined;
}

/** Phase 4a: a column-0 line must be `plainKey:` or `plainKey: value`; returns the key. */
function requireTopLevelKey(lexed: Lexed, where: Where): string {
  if (lexed.dashes > 0) {
    refuse("a list at column 0 is not accepted; indent a list under its key", where);
  }
  if (lexed.key === undefined) {
    refuse("a line at column 0 must be `key:` or `key: value`", where);
  }
  if (lexed.keyQuoted || !PLAIN_KEY.test(lexed.key)) {
    refuse("a key at column 0 must be a plain key (letters, digits, _ . / -)", where);
  }
  if (lexed.key === "items") {
    // kubectl's builder flattens ANY object whose top-level `items` is an array (it asks
    // Unstructured.IsList()), applies the items and drops the wrapper: a ConfigMap with an
    // `items:` list of ClusterRoles would apply the ClusterRoles. Nested `items` (volume
    // projections) is not top-level and stays allowed.
    refuse(
      "a top-level items key is not accepted (kubectl would read the document as a List)",
      where,
      lexed.key,
    );
  }
  return lexed.key;
}

/** Phase 4b: record the three top-level keys the scan interprets, each at most once. */
function readTopLevelKey(st: DocState, key: string, lexed: Lexed, where: Where): void {
  if (key === "apiVersion" || key === "kind") {
    if (st[key] !== undefined) refuse(`duplicate top-level ${key}`, where);
    st[key] = interpreted(lexed.value, key, TYPE_TEXT, where);
    st.pendingColumn = 0;
  } else if (key === "metadata") {
    if (st.sawMetadata) refuse("duplicate top-level metadata", where);
    st.sawMetadata = true;
    if (lexed.value.t !== "empty") refuse("metadata must be a block mapping", where);
    st.inMetadata = true;
  }
}

/** Phase 5a: a line directly under metadata must be `plainKey:` or `plainKey: value`; returns the key. */
function requireMetadataKey(lexed: Lexed, where: Where): string {
  if (lexed.key === undefined) {
    refuse("a line under metadata must be `key:` or `key: value`", where);
  }
  if (lexed.keyQuoted || !PLAIN_KEY.test(lexed.key)) {
    refuse("a key directly under metadata must be a plain key", where);
  }
  if (lexed.key === "generateName") {
    refuse("metadata.generateName is not accepted; give metadata.name", where, lexed.key);
  }
  return lexed.key;
}

/** Phase 5b: record metadata.name and metadata.namespace, each at most once. */
function readMetadataValue(
  st: DocState,
  key: "name" | "namespace",
  lexed: Lexed,
  where: Where,
): void {
  if (st[key] !== undefined) refuse(`duplicate metadata.${key}`, where);
  st[key] = interpreted(
    lexed.value,
    `metadata.${key}`,
    key === "name" ? DNS_SUBDOMAIN : NAME_TEXT,
    where,
  );
  st.pendingColumn = st.childIndent;
}

/** Phase 5: inside metadata, the direct children are the lines at the first child's indentation. */
function readMetadataLine(st: DocState, lexed: Lexed, indent: number, where: Where): void {
  if (st.childIndent === undefined) {
    st.childIndent = indent;
    if (lexed.dashes > 0 || lexed.key === undefined) {
      refuse("metadata must be a block mapping", where);
    }
  } else if (indent < st.childIndent) {
    refuse("inconsistent indentation under metadata", where);
  }
  // Deeper lines, and list entries of the previous child, are not children.
  if (indent !== st.childIndent || lexed.dashes > 0) return;
  const key = requireMetadataKey(lexed, where);
  if (key === "name" || key === "namespace") readMetadataValue(st, key, lexed, where);
}

/** Phase 6: once every line is read, the document must be one allowlisted object in the namespace. */
function finishDocument(st: DocState, where: Where, ns: string): ScannedObject {
  if (st.kind === undefined || st.apiVersion === undefined) {
    refuse("every document needs a top-level apiVersion and kind", where);
  }
  if (!st.sawMetadata) refuse("every document needs a top-level metadata block", where);
  if (st.name === undefined) refuse("every document needs metadata.name", where);
  const versions = Object.hasOwn(ALLOWED, st.kind) ? ALLOWED[st.kind] : undefined;
  if (versions === undefined) {
    refuse("this kind is not on the namespaced allowlist", where);
  }
  if (!versions.includes(st.apiVersion)) {
    refuse(
      `apiVersion is not the one paired with this kind (expected ${versions.join(" or ")})`,
      where,
    );
  }
  if (st.namespace !== undefined && st.namespace !== ns) {
    refuse("metadata.namespace differs from the namespace argument", where);
  }
  return {
    apiVersion: st.apiVersion,
    kind: st.kind,
    name: st.name,
    ...(st.namespace === undefined ? {} : { namespace: st.namespace }),
  };
}

/**
 * Scan one document; returns its object, or `undefined` when it holds no content at all. The phases
 * run in this order for every line, and then once for the document.
 */
export function scanDocument(
  lines: readonly DocLine[],
  docNo: number,
  ns: string,
): ScannedObject | undefined {
  const st: DocState = {
    apiVersion: undefined,
    kind: undefined,
    sawMetadata: false,
    name: undefined,
    namespace: undefined,
    hasContent: false,
    blockColumn: undefined,
    inMetadata: false,
    childIndent: undefined,
    pendingColumn: undefined,
  };

  for (const { no, text } of lines) {
    const where: Where = { doc: docNo, line: no };
    const indent = skipSpaces(text, 0);
    const rest = text.slice(indent);

    if (isSkipped(st, indent, rest)) continue; // 1. block scalar content, blanks, comments
    noteContent(st, indent, where); // 2. the first line is at column 0
    checkNoContinuation(st, indent, where); // 3. interpreted values stay on one line

    const lexed = lexLine(rest, indent, where);
    if (lexed.value.t === "block") st.blockColumn = lexed.column;

    if (indent === 0) {
      st.inMetadata = false;
      st.childIndent = undefined;
      readTopLevelKey(st, requireTopLevelKey(lexed, where), lexed, where); // 4. column 0
    } else if (st.inMetadata) {
      readMetadataLine(st, lexed, indent, where); // 5. a line under metadata
    }
  }

  if (!st.hasContent) return undefined;
  return finishDocument(st, { doc: docNo, line: lines.at(-1)?.no ?? 1 }, ns); // 6. the document
}
