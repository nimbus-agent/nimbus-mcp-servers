/** Operations alert tools: read, list, acknowledge and close. */

import { z } from "zod";
import { mcpJsonResultFromTextIfOk } from "../../../../shared/mcp-tool-kit.ts";
import { acceptedResult, alertIdSchema, alertPreState, opsFetch, opsIdPattern } from "./ops-api.ts";
import type { JiraRegistrars } from "./registrars.ts";
import { requireJiraConfig } from "./rest.ts";

export function registerOpsAlertTools(kit: JiraRegistrars): void {
  const { reg, registerWriteTool } = kit;

  reg(
    "jira_ops_alert_get",
    "Get a Jira Service Management Operations alert by its id (GET /alerts/{id} on the JSM Operations API): status, acknowledged, message, priority, responders. Takes the alert id, not a tinyId or alias.",
    alertIdSchema,
    async (parsed) => {
      const res = await opsFetch(
        requireJiraConfig(),
        `/alerts/${encodeURIComponent(parsed.alertId)}`,
      );
      return mcpJsonResultFromTextIfOk("Jira Operations", res, {
        jsonParseErrorMessage: "Jira Operations: invalid JSON from alert get",
      });
    },
  );

  reg(
    "jira_ops_alert_list",
    "List Jira Service Management Operations alerts (GET /alerts). `query` is the Operations search query; `size` 1-100 (default 25); offset plus size must stay under 20000.",
    z.object({
      query: z.string().min(1).max(1000).optional(),
      size: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).optional(),
      sort: z.enum(["createdAt", "updatedAt"]).optional(),
      order: z.enum(["asc", "desc"]).optional(),
      from: z.string().min(1).max(64).optional(),
      to: z.string().min(1).max(64).optional(),
    }),
    async (parsed) => {
      const size = parsed.size ?? 25;
      const offset = parsed.offset ?? 0;
      if (offset + size >= 20_000) {
        throw new Error("offset plus size must be lower than 20000");
      }
      const search = new URLSearchParams({ size: String(size), offset: String(offset) });
      for (const key of ["query", "sort", "order", "from", "to"] as const) {
        const value = parsed[key];
        if (value !== undefined) search.set(key, value);
      }
      const res = await opsFetch(requireJiraConfig(), `/alerts?${search.toString()}`);
      return mcpJsonResultFromTextIfOk("Jira Operations", res, {
        jsonParseErrorMessage: "Jira Operations: invalid JSON from alert list",
      });
    },
  );

  reg(
    "jira_ops_alert_request_status",
    "Check an asynchronous alert action (GET /alerts/requests/{id}) with the requestId that jira_ops_alert_acknowledge or jira_ops_alert_close returned: whether it was processed and succeeded.",
    z.object({ requestId: z.string().regex(opsIdPattern, "letters, digits, '_' and '-' only") }),
    async (parsed) => {
      const res = await opsFetch(
        requireJiraConfig(),
        `/alerts/requests/${encodeURIComponent(parsed.requestId)}`,
      );
      return mcpJsonResultFromTextIfOk("Jira Operations", res, {
        jsonParseErrorMessage: "Jira Operations: invalid JSON from request status",
      });
    },
  );

  registerWriteTool(
    "jira_ops_alert_acknowledge",
    {
      mutates: "jira.ops.alert.acknowledge",
      // No unacknowledge tool is built, so the alert's state before is captured instead.
      recoverable: false,
      capturePreState: alertPreState,
      scopeTargetOf: (p) => ({ kind: "alert", value: p.alertId }),
    },
    "Acknowledge a Jira Service Management Operations alert (POST /alerts/{id}/acknowledge; the API takes no body). The action is asynchronous: this returns {status: accepted, requestId}, not completion; check it with jira_ops_alert_request_status. Takes the alert id, not a tinyId or alias.",
    alertIdSchema,
    async (parsed) => {
      const res = await opsFetch(
        requireJiraConfig(),
        `/alerts/${encodeURIComponent(parsed.alertId)}/acknowledge`,
        { method: "POST" },
      );
      return acceptedResult(res);
    },
  );

  registerWriteTool(
    "jira_ops_alert_close",
    {
      mutates: "jira.ops.alert.close",
      // The Operations API has no reopen, so the alert's state before is captured.
      recoverable: false,
      capturePreState: alertPreState,
      scopeTargetOf: (p) => ({ kind: "alert", value: p.alertId }),
    },
    "Close a Jira Service Management Operations alert (POST /alerts/{id}/close; the API takes no body). It cannot be reopened through this API. The action is asynchronous: this returns {status: accepted, requestId}, not completion. To resolve an incident use jira_issue_transition; incidents are Jira issues.",
    alertIdSchema,
    async (parsed) => {
      const res = await opsFetch(
        requireJiraConfig(),
        `/alerts/${encodeURIComponent(parsed.alertId)}/close`,
        { method: "POST" },
      );
      return acceptedResult(res);
    },
  );
}
