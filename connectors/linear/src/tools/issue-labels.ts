/** Adding and removing an issue's labels. */

import { z } from "zod";
import { mcpJsonResult as jsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { linearGqlData, linearGraphql } from "./graphql.ts";
import type { LinearRegistrars } from "./registrars.ts";

/** `issueUpdate` with `field` only: the label set changes by the named ids, never replaced. */
async function changeIssueLabels(
  field: "addedLabelIds" | "removedLabelIds",
  parsed: { issueId: string; labelIds: readonly string[] },
): Promise<ReturnType<typeof jsonResult>> {
  const apiKey = requireProcessEnv("LINEAR_API_KEY");
  const q = `
      mutation IssueLabels($id: String!, $labelIds: [String!]!) {
        issueUpdate(id: $id, input: { ${field}: $labelIds }) {
          success
          issue { id identifier url labels { nodes { id name } } }
        }
      }
    `;
  type Out = { issueUpdate: { success: boolean; issue: Record<string, unknown> | null } };
  const res = await linearGraphql<Out>(apiKey, q, {
    id: parsed.issueId,
    labelIds: parsed.labelIds,
  });
  return jsonResult(linearGqlData(res));
}

export function registerIssueLabelTools(kit: LinearRegistrars): void {
  const { registerWriteTool } = kit;

  /**
   * A label change on one issue: `issueUpdate` with `addedLabelIds` or `removedLabelIds` only, one
   * atomic request that never sends `labelIds` (which would REPLACE the whole set).
   */
  const linearIssueLabelsSchema = z.object({
    issueId: z.string().min(1).max(255),
    labelIds: z
      .array(z.string().min(1).max(255))
      .min(1)
      .max(50)
      .refine((ids) => new Set(ids).size === ids.length, "a label id is named twice"),
  });

  registerWriteTool(
    "linear_issue_labels_add",
    {
      mutates: "linear.issue.labels.add",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "issue", value: p.issueId }),
    },
    "Add labels (by label id) to a Linear issue in one request; it only adds, and cannot remove or replace any label already on the issue.",
    linearIssueLabelsSchema,
    (parsed) => changeIssueLabels("addedLabelIds", parsed),
  );

  registerWriteTool(
    "linear_issue_labels_remove",
    {
      mutates: "linear.issue.labels.remove",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "issue", value: p.issueId }),
    },
    "Remove labels (by label id) from a Linear issue in one request; it removes only the labels named, adds none, and never deletes a label from the workspace.",
    linearIssueLabelsSchema,
    (parsed) => changeIssueLabels("removedLabelIds", parsed),
  );
}
