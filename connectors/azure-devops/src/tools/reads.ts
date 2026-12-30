/** One ticket, and the ticket types of a project. */

import { z } from "zod";
import {
  type createZodToolRegistrar,
  mcpJsonResult as jsonResult,
} from "../../../../shared/mcp-tool-kit.ts";
import { projectSchema, ticketIdSchema } from "../args.ts";
import { type AzureSettings, azureSettings } from "../settings.ts";
import {
  pageOf,
  readTicket,
  readType,
  readTypes,
  SHOWN_DESCRIPTION,
  type Ticket,
} from "../ticket.ts";

type Registrar = ReturnType<typeof createZodToolRegistrar>;

/** The text the ticket's form shows, which is the one a change replaces. */
async function shownDescription(settings: AzureSettings, { texts, project, type }: Ticket) {
  if (texts.description === null && texts.repro_steps === null) return null;
  const { textField: field } = await readType(settings, project, type);
  const stored = texts[field];
  if (stored === null) return null;
  const { text, format } = stored;
  return {
    field,
    text: text.slice(0, SHOWN_DESCRIPTION),
    format,
    length: text.length,
    truncated: text.length > SHOWN_DESCRIPTION,
  };
}

export function registerReadTools(reg: Registrar): void {
  reg(
    "azure_devops_ticket_get",
    "Get one ticket (work item) of Azure DevOps: revision, project, type, title, state, assignee, description (a bug's is its repro steps; cut at 16,384 characters, `length` is the whole) and comment count. The writes that change a ticket need its `revision`.",
    z.object({ ticketId: ticketIdSchema }),
    async ({ ticketId }) => {
      const settings = azureSettings();
      const ticket = await readTicket(settings, ticketId);
      return jsonResult({
        id: ticket.id,
        revision: ticket.revision,
        project: ticket.project,
        type: ticket.type,
        title: ticket.title,
        state: ticket.state,
        assigned_to: ticket.assignee,
        description: await shownDescription(settings, ticket),
        page: pageOf(settings, ticket.project, ticket.id),
        changed_at: ticket.changedAt,
        comment_count: ticket.comments,
      });
    },
  );

  reg(
    "azure_devops_ticket_type_list",
    "List the ticket types of an Azure DevOps project that are in use, each with the states a ticket of that type can have and their category (Proposed, InProgress, Resolved, Completed, Removed).",
    z.object({ project: projectSchema }),
    async ({ project }) => {
      const types = await readTypes(azureSettings(), project);
      return jsonResult({ project, types: types.map(({ name, states }) => ({ name, states })) });
    },
  );
}
