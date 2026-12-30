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
  type LongText,
  pageOf,
  readTicket,
  readType,
  SHOWN_DESCRIPTION,
  TEXT_FIELDS,
  type TextField,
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
export function descriptionOperations(
  field: TextField,
  text: string,
  format: TextFormat = "markdown",
): Operation[] {
  const name = TEXT_FIELDS[field];
  const value = format === "markdown" ? "Markdown" : "Html";
  return [setField(name, text), { op: "add", path: `/multilineFieldsFormat/${name}`, value }];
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

function descriptionChange({ texts }: Ticket, field: TextField, format: TextFormat): Obj {
  const stored = texts[field];
  const text = stored?.text ?? "";
  const cut = text.length > SHOWN_DESCRIPTION;
  return {
    field,
    now: capText(text, ASKED_DESCRIPTION) ?? "(none)",
    length_now: text.length,
    ...(stored === null ? {} : { format_now: stored.format }),
    format_new: format,
    ...(cut
      ? {
          note: `all of the present text is replaced, also what azure_devops_ticket_get cuts off after ${String(SHOWN_DESCRIPTION)} characters`,
        }
      : {}),
  };
}

/** Of a text only the format is compared: Azure DevOps cleans the HTML it is given. */
function holdsText(stored: LongText | null, text: string, format: TextFormat): boolean {
  return text.trim() === "" ? (stored?.text ?? "").trim() === "" : stored?.format === format;
}

interface UpdateArgs extends Target {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly format?: TextFormat | undefined;
}

/** What one update does to one value of the ticket. */
interface Part {
  readonly operations: readonly Operation[];
  readonly changes: Obj;
  readonly before: Obj;
  readonly now: (after: Ticket) => Obj;
  readonly holds: (after: Ticket) => boolean;
}

function titlePart(ticket: Ticket, title: string): Part {
  return {
    operations: [titleOperation(title)],
    changes: { title: { now: ticket.title, new: title } },
    before: { title: ticket.title },
    now: (after) => ({ title: after.title }),
    holds: (after) => after.title === title,
  };
}

function descriptionPart(ticket: Ticket, field: TextField, text: string, format: TextFormat): Part {
  const old = ticket.texts[field];
  return {
    operations: descriptionOperations(field, text, format),
    changes: { description: descriptionChange(ticket, field, format) },
    before: {
      description: old?.text ?? null,
      description_field: field,
      description_format: old?.format ?? null,
    },
    now: (after) => ({
      description_field: field,
      description_format: after.texts[field]?.format ?? format,
    }),
    holds: (after) => holdsText(after.texts[field], text, format),
  };
}

export async function planUpdate(args: UpdateArgs): Promise<TicketChange> {
  const refusal = updateRefusal(args);
  if (refusal !== undefined) throw new Error(refusal);
  const { settings, ticket } = await current(args);
  const { title, description, format = "markdown" } = args;
  const parts: Part[] = title === undefined ? [] : [titlePart(ticket, title)];
  if (description !== undefined) {
    const { textField } = await readType(settings, ticket.project, ticket.type);
    parts.push(descriptionPart(ticket, textField, description, format));
  }
  const merged = (values: readonly Obj[]): Obj => Object.assign({}, ...values);
  return {
    settings,
    ticket,
    operations: parts.flatMap((part) => part.operations),
    changes: merged(parts.map((part) => part.changes)),
    before: merged(parts.map((part) => part.before)),
    now: (after) => merged(parts.map((part) => part.now(after))),
    holds: (after) => parts.every((part) => part.holds(after)),
  };
}

export async function planState(args: Target & { state: string }): Promise<TicketChange> {
  const { settings, ticket } = await current(args);
  const { states } = await readType(settings, ticket.project, ticket.type);
  if (!states.some(({ name }) => name === args.state)) {
    const there = states.map(({ name }) => name).join(", ");
    throw new Error(
      `a ${ticket.type} in "${ticket.project}" has no state "${args.state}", but: ${there}`,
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
