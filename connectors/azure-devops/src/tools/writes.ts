/** Making a ticket, commenting on one, and changing its texts, state or assignee. */

import { z } from "zod";
import type { WriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import { refusalOf } from "../../../../shared/error-text.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import {
  assigneeSchema,
  commentSchema,
  descriptionSchema,
  formatRefusal,
  formatSchema,
  projectSchema,
  revisionSchema,
  stateSchema,
  type TextFormat,
  ticketIdSchema,
  titleSchema,
  typeSchema,
  updateRefusal,
} from "../args.ts";
import {
  applyChange,
  descriptionOperations,
  namedTicket,
  planAssign,
  planState,
  planUpdate,
  questionOf,
  recordOf,
  resultOf,
  type TicketChange,
  titleOperation,
  writtenTicket,
} from "../changes.ts";
import { azureWrite, beforeSending, MAYBE_CHANGED } from "../client.ts";
import { type AzureSettings, azureSettings, requireListed } from "../settings.ts";
import { pageOf, readTicket, readType, VERSION } from "../ticket.ts";

interface Writes {
  readonly registerWriteTool: WriteToolRegistrar;
}

const ticketScope = (p: { ticketId: number }) => ({ kind: "ticket", value: String(p.ticketId) });

interface NewTicket {
  readonly project: string;
  readonly type: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly format?: TextFormat | undefined;
}

/** The settings to make a ticket with; throws for one that cannot be made. */
function settingsFor(args: NewTicket): AzureSettings {
  const refusal = formatRefusal(args);
  if (refusal !== undefined) throw new Error(refusal);
  const settings = azureSettings();
  requireListed(settings, args.project);
  return settings;
}

async function createTicket(args: NewTicket) {
  const { project, type, title, description, format } = args;
  const { settings, texts } = await beforeSending(async () => {
    const at = settingsFor(args);
    if (description === undefined) return { settings: at, texts: [] };
    const { textField } = await readType(at, project, type);
    return { settings: at, texts: descriptionOperations(textField, description, format) };
  });
  const at = `/${encodeURIComponent(project)}/_apis/wit/workitems/$${encodeURIComponent(type)}`;
  const answer = await azureWrite(settings, {
    method: "POST",
    path: `${at}?api-version=${VERSION}`,
    contentType: "application/json-patch+json",
    body: [titleOperation(title), ...texts],
  });
  const made = writtenTicket(answer);
  return jsonResult({
    ...resultOf(settings, made, made.title === title),
    title: made.title,
    type: made.type,
  });
}

interface NewComment {
  readonly ticketId: number;
  readonly body: string;
  readonly format?: TextFormat | undefined;
}

async function addComment({ ticketId, body, format = "markdown" }: NewComment) {
  const { settings, project } = await beforeSending(async () => {
    const at = azureSettings();
    return { settings: at, project: (await readTicket(at, ticketId)).project };
  });
  const at = `/${encodeURIComponent(project)}/_apis/wit/workItems/${String(ticketId)}/comments`;
  const answer = await azureWrite(settings, {
    method: "POST",
    path: `${at}?format=${format}&api-version=7.1-preview.4`,
    contentType: "application/json",
    body: { text: body },
  });
  if (!Number.isSafeInteger(answer["id"])) {
    throw new TypeError(`Azure DevOps: the answer does not show the comment${MAYBE_CHANGED}`);
  }
  return jsonResult({
    ok: true,
    ticket_id: ticketId,
    comment_id: answer["id"],
    format,
    page: pageOf(settings, project, ticketId),
  });
}

function registerAdditions({ registerWriteTool }: Writes): void {
  registerWriteTool(
    "azure_devops_ticket_create",
    {
      mutates: "azure_devops.ticket.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "project", value: p.project }),
      refuseBefore: (p) => refusalOf(() => settingsFor(p)),
    },
    "Create a ticket (work item) in an Azure DevOps project, of a type the project has (see azure_devops_ticket_type_list). Only the title and, if given, the description are set; the description (for a bug: its repro steps) is Markdown unless `format` is html.",
    z.object({
      project: projectSchema,
      type: typeSchema,
      title: titleSchema,
      description: descriptionSchema.optional(),
      format: formatSchema.optional(),
    }),
    createTicket,
  );

  registerWriteTool(
    "azure_devops_ticket_comment_add",
    {
      mutates: "azure_devops.ticket.comment",
      recoverable: true,
      scopeTargetOf: ticketScope,
      summarize: (p) =>
        beforeSending(async () => namedTicket(await readTicket(azureSettings(), p.ticketId))),
      // A comment has no revision to test: this looks at the ticket's name and project once more.
      approvesSummary: true,
    },
    "Add a comment to an Azure DevOps ticket. `body` is Markdown unless `format` is html.",
    z.object({
      ticketId: ticketIdSchema,
      body: commentSchema,
      format: formatSchema.optional(),
    }),
    addComment,
  );
}

type Plan<T> = (args: T) => Promise<TicketChange>;

/** What the three changes share: the old value is asked about, and recorded so it can be put back. */
function changeGuards<T extends { ticketId: number }>(planned: Plan<T>) {
  const plan = (p: T) => beforeSending(() => planned(p));
  return {
    recoverable: false,
    scopeTargetOf: ticketScope,
    summarize: async (p: T) => questionOf(await plan(p)),
    capturePreState: async (p: T) => recordOf(await plan(p)),
  };
}

function changeHandler<T>(planned: Plan<T>) {
  return async (p: T) => jsonResult(await applyChange(await beforeSending(() => planned(p))));
}

function registerChanges({ registerWriteTool }: Writes): void {
  const target = { ticketId: ticketIdSchema, revision: revisionSchema };
  const atRevision =
    "`revision` is the one azure_devops_ticket_get gave: if the ticket has changed since, nothing is changed.";

  registerWriteTool(
    "azure_devops_ticket_update",
    {
      mutates: "azure_devops.ticket.update",
      refuseBefore: updateRefusal,
      ...changeGuards(planUpdate),
    },
    `Replace the title, the description or both of an Azure DevOps ticket. The whole description (of a bug: its repro steps) is replaced; it is Markdown unless \`format\` is html. ${atRevision}`,
    z.object({
      ...target,
      title: titleSchema.optional(),
      description: descriptionSchema.optional(),
      format: formatSchema.optional(),
    }),
    changeHandler(planUpdate),
  );

  registerWriteTool(
    "azure_devops_ticket_state_set",
    { mutates: "azure_devops.ticket.state", ...changeGuards(planState) },
    `Set the state of an Azure DevOps ticket to one its type has, spelled exactly (see azure_devops_ticket_type_list). ${atRevision}`,
    z.object({ ...target, state: stateSchema }),
    changeHandler(planState),
  );

  registerWriteTool(
    "azure_devops_ticket_assign",
    { mutates: "azure_devops.ticket.assign", ...changeGuards(planAssign) },
    `Assign an Azure DevOps ticket to one person by sign-in address (\`assignee\`), or to nobody with "". ${atRevision}`,
    z.object({ ...target, assignee: assigneeSchema }),
    changeHandler(planAssign),
  );
}

export function registerWriteTools(writes: Writes): void {
  registerAdditions(writes);
  registerChanges(writes);
}
