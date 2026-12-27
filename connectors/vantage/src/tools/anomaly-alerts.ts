/** The Vantage cost anomaly alert reads. */

import { z } from "zod";
import { MAX_EPOCH_MS } from "../../../../shared/cost-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { vantageAnomalyAlert } from "../anomaly-alert.ts";
import { tokenArg } from "./args.ts";
import { BUDGETS_PAGE_LIMIT, mappedPageResult, pageFromCursor } from "./pages.ts";
import type { ReadRegistrar } from "./registrars.ts";
import { orNotFound, type VantageGet } from "./rest.ts";

export function registerAnomalyAlertReads(reg: ReadRegistrar, get: VantageGet): void {
  reg(
    "vantage_anomaly_alert_list",
    "List Vantage cost anomaly alerts (`GET /anomaly_alerts`), one page per call. `sinceMs` / `untilMs` (epoch milliseconds, sent as UTC timestamps) bound when the alerts were raised; each is sent only when given. `provider`, `service` and `costReportToken` narrow the list to one provider, one service or one cost report. Returns `{ items, nextCursor, skipped }`: pass `nextCursor` back as `cursor` for the next page; it is null on the last page. Each item is `{ token, createdAt, alertedAt, category, provider, service, amount, previousAmount, sevenDayAverage, status, feedback, resources, costReportToken }`: `amount` is the anomalous cost, `previousAmount` and `sevenDayAverage` what it is compared with, all numbers in the workspace's currency or null. `status` and `feedback` are Vantage's own values, verbatim; this connector cannot change an alert's status. `skipped` counts alerts with no token.",
    z.object({
      cursor: z.string().nullable().optional(),
      limit: z.number().int().min(1).max(BUDGETS_PAGE_LIMIT).optional(),
      sinceMs: z.number().int().min(0).max(MAX_EPOCH_MS).optional(),
      untilMs: z.number().int().min(0).max(MAX_EPOCH_MS).optional(),
      provider: z.string().min(1).max(100).optional(),
      service: z.string().min(1).max(100).optional(),
      costReportToken: tokenArg.optional(),
    }),
    async (p) => {
      const page = pageFromCursor(p.cursor);
      if (p.sinceMs !== undefined && p.untilMs !== undefined && p.sinceMs > p.untilMs) {
        throw new Error("sinceMs must not be after untilMs");
      }
      const search = new URLSearchParams({
        limit: String(p.limit ?? BUDGETS_PAGE_LIMIT),
        page: String(page),
      });
      if (p.sinceMs !== undefined) search.set("start_date", new Date(p.sinceMs).toISOString());
      if (p.untilMs !== undefined) search.set("end_date", new Date(p.untilMs).toISOString());
      if (p.provider !== undefined) search.set("provider", p.provider);
      if (p.service !== undefined) search.set("service", p.service);
      if (p.costReportToken !== undefined) search.set("cost_report_token", p.costReportToken);
      return mappedPageResult(
        await get(`/anomaly_alerts?${search.toString()}`),
        "anomaly_alerts",
        page,
        vantageAnomalyAlert,
      );
    },
  );

  reg(
    "vantage_anomaly_alert_get",
    "Fetch one Vantage cost anomaly alert by token (`GET /anomaly_alerts/{alertToken}`), shaped as in `vantage_anomaly_alert_list`. `status` is Vantage's own value; this connector has no status write. Throws when no such alert exists.",
    z.object({ alertToken: tokenArg }),
    async (p) => {
      const raw = await orNotFound(
        () => get(`/anomaly_alerts/${encodeURIComponent(p.alertToken)}`),
        `no Vantage anomaly alert ${p.alertToken}`,
      );
      const alert = vantageAnomalyAlert(raw);
      if (alert === null) {
        throw new Error(`Vantage returned no readable anomaly alert ${p.alertToken}`);
      }
      return jsonResult(alert);
    },
  );
}
