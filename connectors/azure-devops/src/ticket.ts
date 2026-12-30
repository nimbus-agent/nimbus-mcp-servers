/** A ticket (Azure DevOps calls it a work item) and the types of a project, as they are read. */

import {
  listOrEmpty,
  type Obj,
  str,
  stringOrNull,
  textAt,
  textOrNull,
} from "../../../shared/json-reply.ts";
import { asRecord } from "../../../shared/search-filter.ts";
import type { TextFormat } from "./args.ts";
import { azureRead } from "./client.ts";
import { type AzureSettings, isListed, requireListed } from "./settings.ts";

/** The version of the interface every request but a comment names. */
export const VERSION = "7.1";

/** The longest description the read tool gives. */
export const SHOWN_DESCRIPTION = 16_384;

interface Assignee {
  readonly name: string | null;
  readonly address: string | null;
}

/**
 * Where a ticket keeps its long text. A bug's form shows its repro steps and no description, so a
 * description written to a bug would be stored where nobody sees it.
 */
export type TextField = "description" | "repro_steps";

export const TEXT_FIELDS: Readonly<Record<TextField, string>> = {
  description: "System.Description",
  repro_steps: "Microsoft.VSTS.TCM.ReproSteps",
};

export interface LongText {
  readonly text: string;
  readonly format: TextFormat;
}

export interface Ticket {
  readonly id: number;
  readonly revision: number;
  readonly project: string;
  readonly type: string;
  readonly title: string;
  readonly state: string;
  readonly assignee: Assignee | null;
  readonly texts: Readonly<Record<TextField, LongText | null>>;
  readonly changedAt: string | null;
  readonly comments: number;
}

function assigneeOf(value: unknown): Assignee | null {
  const person = asRecord(value);
  if (person === undefined) return null;
  return { name: textAt(person, "displayName"), address: textAt(person, "uniqueName") };
}

function longText(answer: Obj, fields: Obj, field: TextField): LongText | null {
  const text = stringOrNull(fields[TEXT_FIELDS[field]]);
  if (text === null) return null;
  const format = asRecord(answer["multilineFieldsFormat"])?.[TEXT_FIELDS[field]];
  const markdown = typeof format === "string" && format.toLowerCase() === "markdown";
  return { text, format: markdown ? "markdown" : "html" };
}

/** The ticket an answer holds, or undefined when it holds none that can be used. */
export function ticketOf(answer: Obj): Ticket | undefined {
  const { id, rev } = answer;
  const fields = asRecord(answer["fields"]) ?? {};
  const project = str(fields["System.TeamProject"]);
  if (!Number.isSafeInteger(id) || !Number.isSafeInteger(rev) || project === undefined) {
    return undefined;
  }
  const comments = fields["System.CommentCount"];
  return {
    id: Number(id),
    revision: Number(rev),
    project,
    type: str(fields["System.WorkItemType"]) ?? "",
    title: str(fields["System.Title"]) ?? "",
    state: str(fields["System.State"]) ?? "",
    assignee: assigneeOf(fields["System.AssignedTo"]),
    texts: {
      description: longText(answer, fields, "description"),
      repro_steps: longText(answer, fields, "repro_steps"),
    },
    changedAt: textOrNull(fields["System.ChangedDate"]),
    comments: typeof comments === "number" ? comments : 0,
  };
}

/** The ticket, if it is in a project this connector may touch; the refusal tells nothing of it. */
export async function readTicket(settings: AzureSettings, ticketId: number): Promise<Ticket> {
  const path = `/_apis/wit/workitems/${String(ticketId)}?api-version=${VERSION}`;
  const ticket = ticketOf(await azureRead(settings, path));
  if (ticket?.id !== ticketId) {
    throw new Error(`Azure DevOps: the answer does not show ticket ${String(ticketId)}`);
  }
  if (isListed(settings, ticket.project)) return ticket;
  throw new Error(
    `ticket ${String(ticketId)} is in a project that is not in AZURE_DEVOPS_PROJECTS`,
  );
}

/** The page a person opens; what Azure DevOps gives as `url` is the interface's address. */
export function pageOf(settings: AzureSettings, project: string, ticketId: number): string {
  const at = `${settings.org}/${encodeURIComponent(project)}`;
  return `https://dev.azure.com/${at}/_workitems/edit/${String(ticketId)}`;
}

interface TicketType {
  readonly name: string;
  readonly textField: TextField;
  readonly states: ReadonlyArray<{ readonly name: string; readonly category: string | null }>;
}

function typeOf(type: Obj | undefined): TicketType | undefined {
  const name = str(type?.["name"]);
  if (name === undefined) return undefined;
  const states = listOrEmpty(type?.["states"]).flatMap((entry) => {
    const state = asRecord(entry) ?? {};
    const called = str(state["name"]);
    return called === undefined ? [] : [{ name: called, category: textAt(state, "category") }];
  });
  const hasSteps = listOrEmpty(type?.["fields"]).some(
    (field) => asRecord(field)?.["referenceName"] === TEXT_FIELDS.repro_steps,
  );
  return { name, states, textField: hasSteps ? "repro_steps" : "description" };
}

const typesPath = (project: string): string =>
  `/${encodeURIComponent(project)}/_apis/wit/workitemtypes`;

/** One type, in use or not; Azure DevOps refuses one the project does not have. */
export async function readType(
  settings: AzureSettings,
  project: string,
  name: string,
): Promise<TicketType> {
  const path = `${typesPath(project)}/${encodeURIComponent(name)}?api-version=${VERSION}`;
  const type = typeOf(await azureRead(settings, path));
  if (type !== undefined) return type;
  throw new TypeError(`Azure DevOps: the answer does not show the type "${name}"`);
}

/** The types of a project that are in use, with their states. */
export async function readTypes(settings: AzureSettings, project: string): Promise<TicketType[]> {
  requireListed(settings, project);
  const path = `${typesPath(project)}?api-version=${VERSION}`;
  const answer = await azureRead(settings, path);
  if (!Array.isArray(answer["value"])) {
    throw new TypeError(`Azure DevOps: the answer does not list the types of "${project}"`);
  }
  return answer["value"].flatMap((entry) => {
    const type = asRecord(entry);
    return type?.["isDisabled"] === true ? [] : (typeOf(type) ?? []);
  });
}
