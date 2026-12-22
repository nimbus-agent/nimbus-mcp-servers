import { textOrNull } from "../../../shared/cost-kit.ts";
import { at, listOrEmpty } from "../../../shared/json-reply.ts";
import { asRecord } from "../../../shared/search-filter.ts";

export interface PerspectiveGroup {
  readonly id: string;
  readonly name: string | null;
  readonly type: string;
}

export interface Perspective {
  readonly id: string;
  readonly name: string;
  readonly includeInReports: boolean | null;
  readonly rules: readonly unknown[];
  readonly merges: readonly unknown[];
  readonly groups: readonly PerspectiveGroup[];
}

/** The other constants name the assets a rule mentions, IAM users among them. */
const GROUP_TYPES = new Set(["Static Group", "Dynamic Group", "Dynamic Group Block"]);

/** The documentation shows this flag as a boolean and as a string. */
function flag(value: unknown): boolean | null {
  if (value === true || value === "true") return true;
  return value === false || value === "false" ? false : null;
}

function groupsOf(constant: unknown): PerspectiveGroup[] {
  const type = at(constant, ["type"]);
  if (typeof type !== "string" || !GROUP_TYPES.has(type)) return [];
  return listOrEmpty(at(constant, ["list"])).flatMap((raw) => {
    const id = textOrNull(at(raw, ["ref_id"]));
    return id === null ? [] : [{ id, name: textOrNull(at(raw, ["name"])), type }];
  });
}

/** A perspective from its schema reply, or null when it has no schema or name. */
export function cloudhealthPerspective(id: string, reply: unknown): Perspective | null {
  const schema = asRecord(at(reply, ["schema"]));
  const name = textOrNull(schema?.["name"]);
  if (schema === undefined || name === null) return null;
  return {
    id,
    name,
    includeInReports: flag(schema["include_in_reports"]),
    rules: listOrEmpty(schema["rules"]),
    merges: listOrEmpty(schema["merges"]),
    groups: listOrEmpty(schema["constants"]).flatMap(groupsOf),
  };
}
