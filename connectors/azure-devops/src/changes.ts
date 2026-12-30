/**
 * The three changes to a ticket that is there: its texts, its state, its assignee. Each reads the
 * ticket, refuses what cannot be, and is sent as ONE request that tests the revision the caller
 * was shown, so nothing can come between what was shown and what is changed.
 */

import { capText } from "../../../shared/cap-text.ts";
import type { Obj } from "../../../shared/json-reply.ts";
import { type TextFormat, updateRefusal } from "./args.ts";
import { azureWrite, MAYBE_CHANGED } from "./client.ts";
import { type AzureSettings, azureSettings } from "./settings.ts";
import {
  pageOf,
  readTicket,
  readTypes,
  SHOWN_DESCRIPTION,
  type Ticket,
  ticketOf,
  VERSION,
} from "./ticket.ts";

/** How much of the old description a question shows. */
const ASKED_DESCRIPTION = 2000;

interface Operation {
  readonly op: "add" | "test";
  readonly path: string;
  readonly value: unknown;
}

interface Target {
  readonly ticketId: number;
  readonly revision: number;
}

/** One change, checked and ready to be asked about, recorded and sent. */
export interface TicketChange {
  readonly settings: AzureSettings;
  readonly ticket: Ticket;
  readonly operations: readonly Operation[];
  /** For the question: each value as it is and as it will be. */
  readonly changes: Obj;
  /** For the record: every old value whole, so that it can be put back. */
  readonly before: Obj;
  /** The changed values as the ticket has them afterwards. */
  readonly now: (after: Ticket) => Obj;
  readonly holds: (after: Ticket) => boolean;
}

const setField = (name: string, value: string): Operation => ({
  op: "add",
  path: `/fields/${name}`,
  value,
});

export const titleOperation = (title: string): Operation => setField("System.Title", title);

/** A text always goes with its format: without one Azure DevOps reads it as the last was. */
export function descriptionOperations(text: string, format: TextFormat = "markdown"): Operation[] {
  const value = format === "markdown" ? "Markdown" : "Html";
  return [
    setField("System.Description", text),
    { op: "add", path: "/multilineFieldsFormat/System.Description", value },
  ];
}

async function current({ ticketId, revision }: Target) {
  const settings = azureSettings();
  const ticket = await readTicket(settings, ticketId);
  if (ticket.revision !== revision) {
    throw new Error(
      `ticket ${String(ticketId)} has changed: it is at revision ${String(ticket.revision)}, not ${String(revision)}; read it again`,
    );
  }
  return { settings, ticket };
}

function descriptionChange({ description }: Ticket, format: TextFormat): Obj {
  const text = description?.text ?? "";
  const cut = text.length > SHOWN_DESCRIPTION;
  return {
    now: capText(text, ASKED_DESCRIPTION) ?? "(none)",
    length_now: text.length,
    ...(description === null ? {} : { format_now: description.format }),
    format_new: format,
    ...(cut
      ? {
          note: `all of the present text is replaced, also what azure_devops_ticket_get cuts off after ${String(SHOWN_DESCRIPTION)} characters`,
        }
      : {}),
  };
}

/** Of a text only the format is compared: Azure DevOps cleans the HTML it is given. */
function holdsDescription(after: Ticket, text: string, format: TextFormat): boolean {
  const stored = after.description;
  return text.trim() === "" ? (stored?.text ?? "").trim() === "" : stored?.format === format;
}

interface UpdateArgs extends Target {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly format?: TextFormat | undefined;
}

export async function planUpdate(args: UpdateArgs): Promise<TicketChange> {
  const refusal = updateRefusal(args);
  if (refusal !== undefined) throw new Error(refusal);
  const { settings, ticket } = await current(args);
  const { title, description, format = "markdown" } = args;
  const operations: Operation[] = [];
  const changes: Obj = {};
  const before: Obj = {};
  if (title !== undefined) {
    operations.push(titleOperation(title));
    changes["title"] = { now: ticket.title, new: title };
    before["title"] = ticket.title;
  }
  if (description !== undefined) {
    operations.push(...descriptionOperations(description, format));
    changes["description"] = descriptionChange(ticket, format);
    before["description"] = ticket.description?.text ?? null;
    before["description_format"] = ticket.description?.format ?? null;
  }
  return {
    settings,
    ticket,
    operations,
    changes,
    before,
    holds: (after) =>
      (title === undefined || after.title === title) &&
      (description === undefined || holdsDescription(after, description, format)),
    now: (after) => ({
      ...(title === undefined ? {} : { title: after.title }),
      ...(description === undefined
        ? {}
        : { description_format: after.description?.format ?? format }),
    }),
  };
}

export async function planState(args: Target & { state: string }): Promise<TicketChange> {
  const { settings, ticket } = await current(args);
  const types = await readTypes(settings, ticket.project);
  const states = types.find(({ name }) => name === ticket.type)?.states ?? [];
  if (!states.some(({ name }) => name === args.state)) {
    const others = states.length === 0 ? "" : `, but: ${states.map((s) => s.name).join(", ")}`;
    throw new Error(
      `a ${ticket.type} in "${ticket.project}" has no state "${args.state}"${others}`,
    );
  }
  return {
    settings,
    ticket,
    operations: [setField("System.State", args.state)],
    changes: { state: { now: ticket.state, new: args.state } },
    before: { state: ticket.state },
    holds: (after) => after.state === args.state,
    now: (after) => ({ state: after.state }),
  };
}

function personText({ assignee }: Ticket): string {
  if (assignee === null) return "(nobody)";
  return `${assignee.name ?? "(no name)"} (${assignee.address ?? "no address"})`;
}

export async function planAssign(args: Target & { assignee: string }): Promise<TicketChange> {
  const { settings, ticket } = await current(args);
  const { assignee } = args;
  return {
    settings,
    ticket,
    operations: [setField("System.AssignedTo", assignee)],
    changes: {
      assigned_to: { now: personText(ticket), new: assignee === "" ? "(nobody)" : assignee },
    },
    before: { assigned_to: ticket.assignee },
    holds: (after) =>
      assignee === ""
        ? after.assignee === null
        : after.assignee?.address?.toLowerCase() === assignee.toLowerCase(),
    now: (after) => ({ assigned_to: after.assignee }),
  };
}

/** Which ticket a question is about. */
export function namedTicket({ id, project, type, title }: Ticket): Obj {
  return { ticket: id, project, type, title };
}

export function questionOf({ ticket, changes }: TicketChange): Obj {
  return { ...namedTicket(ticket), changes };
}

export function recordOf({ ticket, before }: TicketChange): Obj {
  return { ...namedTicket(ticket), revision: ticket.revision, before };
}

/** The ticket a write's answer shows, or a failure that leaves open whether the write ran. */
export function writtenTicket(answer: Obj, ticketId?: number): Ticket {
  const ticket = ticketOf(answer);
  if (ticket !== undefined && (ticketId === undefined || ticket.id === ticketId)) return ticket;
  throw new Error(`Azure DevOps: the answer does not show the ticket${MAYBE_CHANGED}`);
}

export function resultOf(settings: AzureSettings, ticket: Ticket, confirmed: boolean): Obj {
  return {
    ok: true,
    ticket_id: ticket.id,
    revision: ticket.revision,
    project: ticket.project,
    page: pageOf(settings, ticket.project, ticket.id),
    confirmed,
  };
}

export async function applyChange(change: TicketChange): Promise<Obj> {
  const { settings, ticket, operations } = change;
  const answer = await azureWrite(settings, {
    method: "PATCH",
    path: `/_apis/wit/workitems/${String(ticket.id)}?api-version=${VERSION}`,
    contentType: "application/json-patch+json",
    body: [{ op: "test", path: "/rev", value: ticket.revision }, ...operations],
  });
  const after = writtenTicket(answer, ticket.id);
  return { ...resultOf(settings, after, change.holds(after)), ...change.now(after) };
}
