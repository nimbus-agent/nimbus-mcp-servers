import { at } from "../../../shared/json-reply.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import type { CloudhealthClient } from "./client.ts";

/** One kind of CloudHealth object, read by its id. */
export interface NodeKind {
  /** The GraphQL type. */
  readonly type: string;
  /** What to call it in an error. */
  readonly label: string;
  readonly fields: string;
}

/**
 * The object `id` names, which must be of this kind: CloudHealth looks every kind up through the
 * same query, and deletes every kind through the same mutation.
 */
export async function readNode(
  client: CloudhealthClient,
  kind: NodeKind,
  id: string,
): Promise<Record<string, unknown>> {
  const data = await client.query(
    `query Node($id: ID!) { node(id: $id) { __typename id ... on ${kind.type} { ${kind.fields} } } }`,
    { id },
  );
  const node = asRecord(data["node"]);
  if (node === undefined || node["__typename"] !== kind.type || node["id"] !== id) {
    throw new Error(`no CloudHealth ${kind.label} ${id}`);
  }
  return node;
}

/** The nodes of a paged list. A reply without one is an error, not an empty list. */
export function nodesOf(data: unknown, field: string): unknown[] {
  const edges = at(data, [field, "edges"]);
  if (!Array.isArray(edges)) throw new Error(`CloudHealth's reply has no list of ${field}`);
  return edges.map((edge) => at(edge, ["node"]));
}
