import { z } from "zod";
import { hasControlChar } from "../../../../shared/control-chars.ts";
import { cliDay, finiteNumber, textOrNull, utcDay } from "../../../../shared/cost-kit.ts";
import { at, mapList } from "../../../../shared/json-reply.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import type { FlexeraClient } from "../client.ts";
import { listIn } from "../org.ts";
import {
  filterTextArg,
  flexeraRecommendation,
  readRecommendation,
  recommendationFilter,
  recommendationIdArg,
  recommendationPreState,
  STATUSES,
  TYPES,
} from "../recommendation.ts";
import type { ReadRegistrar, WriteRegistrar } from "./registrars.ts";

const DEFAULT_LIMIT = 50;

/** The next page's token, out of the URL Flexera gives: the URL itself is never requested. */
function nextCursor(data: unknown): string | null {
  const next = at(data, ["nextPage"]);
  if (next === undefined || next === null || next === "") return null;
  const query = typeof next === "string" ? (next.split("?")[1] ?? "") : "";
  const token = textOrNull(new URLSearchParams(query).get("skipToken"));
  if (token === null) throw new Error("Flexera's reply does not say how to get the next page");
  return token;
}

export function registerRecommendationReads(reg: ReadRegistrar, client: FlexeraClient): void {
  reg(
    "flexera_recommendation_list",
    "List Flexera One's cost recommendations, largest saving first (`GET recommendations/paged`), as the shared recommendation with `accountName`, `region`, `resourceType`, `billingCenterId`, `billingCenterName` and `snoozedUntil`. `saving` is Flexera's estimate per month, without a currency. `status` is a list of `active`, `snoozed`, `rejected` and `realized`, default `[\"active\"]`. `type` is `Rate Reduction`, `Usage Reduction` or `Security`; `vendor` (e.g. `AWS`), `accountId` and `billingCenterId` (with the centers below it) match exactly, and `minSaving` is a saving per month. `limit` is 1 to 200, default 50; pass `nextCursor` back as `cursor` with the same arguments. The tags of a resource and the reason someone gave for a status are not returned. Returns `{ items, nextCursor, skipped, total }`; `total` counts every match.",
    z.object({
      status: z.array(z.enum(STATUSES)).min(1).max(4).optional(),
      type: z.enum(TYPES).optional(),
      vendor: filterTextArg(200).optional(),
      accountId: filterTextArg(200).optional(),
      billingCenterId: filterTextArg(200).optional(),
      minSaving: z.number().min(0).max(1e12).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      cursor: z
        .string()
        .min(1)
        .max(4096)
        .refine((s) => !hasControlChar(s), { message: "the nextCursor of a previous page" })
        .optional(),
    }),
    async (p) => {
      const query = new URLSearchParams({
        filter: recommendationFilter(p),
        orderBy: "savings desc",
        limit: String(p.limit ?? DEFAULT_LIMIT),
        ...(p.cursor === undefined ? {} : { skipToken: p.cursor }),
      });
      const { data } = await client.read({
        service: "recommendations",
        path: `/recommendations/paged?${query.toString()}`,
      });
      const { items, skipped } = mapList(
        listIn(data, ["values"], "recommendations"),
        flexeraRecommendation,
      );
      return jsonResult({
        items,
        nextCursor: nextCursor(data),
        skipped,
        total: finiteNumber(at(data, ["total"])),
      });
    },
  );

  reg(
    "flexera_recommendation_get",
    "Get one Flexera One recommendation by its `recommendationId`, the `id` from `flexera_recommendation_list`, whatever its status, in the shape that tool returns.",
    z.object({ recommendationId: recommendationIdArg }),
    async (p) =>
      jsonResult(flexeraRecommendation(await readRecommendation(client, p.recommendationId))),
  );
}

const snoozedUntilArg = z
  .string()
  .refine((day) => /^\d{4}-\d{2}-\d{2}$/.test(day) && utcDay(day) === day, {
    message: "a day as YYYY-MM-DD",
  });

export function registerRecommendationWrite({
  registerWriteTool,
  client,
  now,
}: {
  registerWriteTool: WriteRegistrar;
  client: FlexeraClient;
  now: () => number;
}): void {
  const refusal = (p: {
    status: string;
    snoozedUntil?: string | undefined;
  }): string | undefined => {
    if (p.snoozedUntil === undefined) return undefined;
    if (p.status !== "snoozed") return "snoozedUntil goes only with status snoozed";
    return p.snoozedUntil > cliDay(now()) ? undefined : "snoozedUntil must be after today (UTC)";
  };

  registerWriteTool(
    "flexera_recommendation_update",
    {
      mutates: "flexera.recommendation.update",
      // The earlier reason and snooze date are replaced; the earlier status and date are recorded.
      recoverable: false,
      capturePreState: async (p) =>
        recommendationPreState(await readRecommendation(client, p.recommendationId)),
      scopeTargetOf: (p) => ({ kind: "recommendation", value: p.recommendationId }),
      refuseBefore: refusal,
    },
    "Set the status of one Flexera One recommendation by its `recommendationId` (`PUT recommendations/updatestatus`): `active`, `snoozed` or `rejected`, for everyone in the organization. It changes no cloud resource. `snoozedUntil` (`YYYY-MM-DD`, after today) is the day a snoozed one becomes active again, and goes only with `snoozed`. `reason` is up to 256 characters, shown to others in Flexera; it replaces the earlier one, which this connector does not show or record. The recommendation is read first, so an unknown id is refused, and so is a `realized` one, whose status could not be set back. Returns `{ ok, recommendationId, status, snoozedUntil }`.",
    z.object({
      recommendationId: recommendationIdArg,
      status: z.enum(["active", "snoozed", "rejected"]),
      snoozedUntil: snoozedUntilArg.optional(),
      reason: z
        .string()
        .trim()
        .min(1)
        .max(256)
        .refine((s) => !hasControlChar(s), { message: "a reason has no control characters" })
        .optional(),
    }),
    async (p) => {
      const refused = refusal(p);
      if (refused !== undefined) throw new Error(refused);
      const raw = await readRecommendation(client, p.recommendationId);
      if (at(raw, ["status"]) === "realized") {
        throw new Error(`Flexera recommendation ${p.recommendationId} is realized: nothing to set`);
      }
      const generationId = textOrNull(at(raw, ["generationId"]));
      await client.write({
        service: "recommendations",
        method: "PUT",
        path: "/recommendations/updatestatus",
        body: {
          id: p.recommendationId,
          status: p.status,
          ...(p.snoozedUntil === undefined ? {} : { snoozedTargetDate: p.snoozedUntil }),
          ...(p.reason === undefined ? {} : { statusReason: p.reason }),
          // Flexera keeps some recommendations in another store, and finds them by this.
          ...(generationId === null ? {} : { generationId }),
        },
      });
      return jsonResult({
        ok: true,
        recommendationId: p.recommendationId,
        status: p.status,
        snoozedUntil: p.snoozedUntil ?? null,
      });
    },
  );
}
