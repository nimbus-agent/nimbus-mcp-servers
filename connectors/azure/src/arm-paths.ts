/**
 * The schemas every model-chosen ARM path value goes through, before any request or consent prompt.
 *
 * A value is checked segment by segment against the forms the Microsoft REST reference documents
 * (docs/superpowers/plans/2026-12-21-cost-step-2-azure.md, "Docs check"): no empty, `.` or `..`
 * segment, no `\`, `?`, `#`, `%`, whitespace or control character, and no host. Each segment is
 * then `encodeURIComponent`-encoded by {@link encodedPath}, so a value cannot leave its segment even
 * if a pattern here were too wide.
 */
import { z } from "zod";

const GUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
/** One ARM name: letters, digits and `. _ ( ) : ~ -`, as resource-group and billing ids use. */
const SEGMENT = /^[A-Za-z0-9._():~-]{1,256}$/;

/** True for a value that can sit in one path segment and mean only itself. */
export function isSafeArmSegment(s: string): boolean {
  return SEGMENT.test(s) && s !== "." && s !== "..";
}

function segments(path: string): string[] | null {
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  const parts = path.slice(1).split("/");
  return parts.every(isSafeArmSegment) ? parts : null;
}

const GUID_RE = new RegExp(`^${GUID}$`);
const lower = (s: string | undefined): string => (s ?? "").toLowerCase();

/** The documented Cost Management and Consumption scope shapes, as lower-cased segment patterns. */
function isKnownScope(parts: readonly string[]): boolean {
  const [a, b, c, d, e, f, g, h] = parts.map(lower);
  if (a === "subscriptions") {
    if (!GUID_RE.test(parts[1] ?? "")) return false;
    return parts.length === 2 || (parts.length === 4 && c === "resourcegroups");
  }
  if (a !== "providers") return false;
  if (b === "microsoft.management") return parts.length === 4 && c === "managementgroups";
  if (b !== "microsoft.billing" || c !== "billingaccounts") return false;
  if (parts.length === 4) return true;
  if (parts.length === 6) {
    return ["departments", "enrollmentaccounts", "billingprofiles", "customers"].includes(e ?? "");
  }
  return (
    parts.length === 8 &&
    e === "billingprofiles" &&
    g === "invoicesections" &&
    d !== "" &&
    f !== "" &&
    h !== ""
  );
}

/** An ARM scope a cost query or budget lives at, returned without a trailing `/`. */
export const armScope = z.string().transform((raw, ctx) => {
  const trimmed = raw.endsWith("/") ? raw.slice(0, -1) : raw;
  const parts = segments(trimmed);
  if (parts === null || !isKnownScope(parts)) {
    ctx.addIssue({
      code: "custom",
      message:
        "scope must be an ARM scope: /subscriptions/{id}, /subscriptions/{id}/resourceGroups/{name}, a /providers/Microsoft.Billing/billingAccounts/... scope or /providers/Microsoft.Management/managementGroups/{id}",
    });
    return z.NEVER;
  }
  return trimmed;
});

export const subscriptionId = z
  .string()
  .regex(GUID_RE, { message: "subscription id must be a GUID" });

export const budgetName = z
  .string()
  .refine((s) => /^[A-Za-z0-9._-]{1,63}$/.test(s) && s !== "." && s !== "..", {
    message: "budget name must be 1-63 letters, digits, '.', '_' or '-'",
  });

const RECOMMENDATION_SUFFIX = ["providers", "microsoft.advisor", "recommendations"];

/** The parts of an Advisor recommendation's ARM id, at subscription or resource level. */
export interface RecommendationIdParts {
  readonly subscriptionId: string;
  readonly resourceUri: string;
  readonly recommendationName: string;
}

function recommendationParts(id: string): RecommendationIdParts | null {
  const parts = segments(id);
  if (parts === null || parts.length < 5) return null;
  if (lower(parts[0]) !== "subscriptions" || !GUID_RE.test(parts[1] ?? "")) return null;
  const tail = parts.slice(-4, -1).map(lower);
  if (tail.join("/") !== RECOMMENDATION_SUFFIX.join("/")) return null;
  const resource = parts.slice(0, -4);
  return {
    subscriptionId: parts[1] ?? "",
    resourceUri: `/${resource.join("/")}`,
    recommendationName: parts[parts.length - 1] ?? "",
  };
}

/** An Advisor recommendation's full ARM id, as the list returns it. Kept as text. */
export const recommendationArmId = z.string().refine((s) => recommendationParts(s) !== null, {
  message:
    "recommendation id must be an Advisor recommendation's ARM id: /subscriptions/{id}[/...]/providers/Microsoft.Advisor/recommendations/{name}",
});

/** The parts of an id {@link recommendationArmId} accepted. */
export function parseRecommendationArmId(id: string): RecommendationIdParts {
  const parts = recommendationParts(id);
  if (parts === null) throw new Error("not an Advisor recommendation id");
  return parts;
}

/** An action group's ARM id, in any case. */
export const actionGroupId = z.string().refine(
  (s) => {
    const parts = segments(s);
    if (parts === null || parts.length !== 8) return false;
    const p = parts.map(lower);
    return (
      p[0] === "subscriptions" &&
      GUID_RE.test(parts[1] ?? "") &&
      p[2] === "resourcegroups" &&
      p[4] === "providers" &&
      p[5] === "microsoft.insights" &&
      p[6] === "actiongroups"
    );
  },
  {
    message:
      "action group must be an ARM id: /subscriptions/{id}/resourceGroups/{rg}/providers/microsoft.insights/actionGroups/{name}",
  },
);

function isRealDay(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m === null) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

export const isoDay = z
  .string()
  .refine(isRealDay, { message: "date must be a real YYYY-MM-DD date" });

export const firstOfMonth = z.string().refine((s) => isRealDay(s) && s.endsWith("-01"), {
  message: "start date must be the first of a month, YYYY-MM-01",
});

/** `scope` split on `/` and each part encoded, then each further segment encoded. */
export function encodedPath(scope: string, ...rest: string[]): string {
  const parts = [...scope.split("/").filter((p) => p !== ""), ...rest];
  return `/${parts.map(encodeURIComponent).join("/")}`;
}

/**
 * A UTC day from an ARM date: a `YYYYMMDD` number or text, or text starting `YYYY-MM-DD`. Read by
 * pattern, never by `Date.parse`, which reads a zone-less timestamp as local time.
 */
export function armDay(value: unknown): string | null {
  let text: string;
  if (typeof value === "number") {
    if (!Number.isInteger(value)) return null;
    text = String(value);
  } else if (typeof value === "string") {
    text = value;
  } else {
    return null;
  }
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(text);
  const day = compact !== null ? `${compact[1]}-${compact[2]}-${compact[3]}` : text.slice(0, 10);
  if (compact === null && !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(text)) return null;
  return isRealDay(day) ? day : null;
}
