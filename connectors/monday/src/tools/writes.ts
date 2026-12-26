/** Creating items, commenting, and changing a column. */

import { z } from "zod";
import type { WriteToolRegistrar } from "../../../../shared/consent-kit.ts";
import { mcpJsonResult as jsonResult } from "../../../../shared/mcp-tool-kit.ts";
import { columnIdSchema, idSchema, nameSchema } from "../args.ts";
import { mondayWrite } from "../client.ts";
import {
  type Assignee,
  applyChange,
  beforeState,
  type ColumnChange,
  planAssign,
  planStatus,
  planUpdate,
  promptSummary,
} from "../column-changes.ts";
import { CREATE_ITEM, CREATE_UPDATE } from "../queries.ts";

interface Writes {
  readonly registerWriteTool: WriteToolRegistrar;
}

interface AssignArgs {
  readonly itemId: string;
  readonly columnId: string;
  readonly userIds: string[];
  readonly teamIds?: string[] | undefined;
}

const itemScope = (p: { itemId: string }) => ({ kind: "item", value: p.itemId });

/**
 * What the three column writes share. None can be undone here, so the item is read and the old
 * value shown in the prompt, then recorded.
 */
function columnGuards<T extends { itemId: string }>(plan: (args: T) => Promise<ColumnChange>) {
  return {
    scopeTargetOf: itemScope,
    summarize: async (p: T) => promptSummary(await plan(p)),
    // Assigning replaces everyone, so someone added while the prompt was open would be lost unseen.
    approvesSummary: true as const,
    capturePreState: async (p: T) => beforeState(await plan(p)),
  };
}

function columnHandler<T>(plan: (args: T) => Promise<ColumnChange>) {
  return async (p: T) => jsonResult(await applyChange(await plan(p)));
}

/** Numbers, as monday's people value takes them; a larger id would be rounded to someone else's. */
const memberIds = z
  .array(idSchema.refine((id) => Number.isSafeInteger(Number(id)), "id is too large"))
  .max(50);

function assigneesOf(userIds: readonly string[], teamIds: readonly string[]): Assignee[] {
  return [
    ...userIds.map((id) => ({ id: Number(id), kind: "person" as const })),
    ...teamIds.map((id) => ({ id: Number(id), kind: "team" as const })),
  ];
}

function planAssignment(p: AssignArgs): Promise<ColumnChange> {
  return planAssign({ ...p, assignees: assigneesOf(p.userIds, p.teamIds ?? []) });
}

function registerAdditions({ registerWriteTool }: Writes): void {
  registerWriteTool(
    "monday_item_create",
    {
      mutates: "monday.item.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "board", value: p.boardId }),
    },
    "Create an item on a monday.com board, in the group `groupId` if given, else the board's top group. Only the name is set.",
    z.object({
      boardId: idSchema,
      name: nameSchema,
      groupId: z.string().min(1).max(128).optional(),
    }),
    async (p) => {
      const variables = { boardId: p.boardId, name: p.name, groupId: p.groupId };
      const item = await mondayWrite(CREATE_ITEM, variables, "create_item", false);
      return jsonResult({ ok: true, board_id: p.boardId, item });
    },
  );

  registerWriteTool(
    "monday_comment_add",
    { mutates: "monday.comment.add", recoverable: true, scopeTargetOf: itemScope },
    "Add a comment (monday.com calls it an update) to an item. monday.com reads `body` as HTML.",
    z.object({ itemId: idSchema, body: z.string().min(1).max(20_000) }),
    async (p) => {
      const variables = { itemId: p.itemId, body: p.body };
      const comment = await mondayWrite(CREATE_UPDATE, variables, "create_update", false);
      return jsonResult({ ok: true, item_id: p.itemId, comment });
    },
  );
}

function registerColumnWrites({ registerWriteTool }: Writes): void {
  registerWriteTool(
    "monday_item_update",
    { mutates: "monday.item.update", recoverable: false, ...columnGuards(planUpdate) },
    'Replace one value of a monday.com item: its name (`columnId` "name"), or a text, long text or date column. A date is "YYYY-MM-DD", optionally with " HH:MM:SS" in UTC. An empty `value` empties the column; a name cannot be empty.',
    z.object({ itemId: idSchema, columnId: columnIdSchema, value: z.string().max(10_000) }),
    columnHandler(planUpdate),
  );

  registerWriteTool(
    "monday_item_status_set",
    { mutates: "monday.item.status", recoverable: false, ...columnGuards(planStatus) },
    "Set a status column of a monday.com item to one of the labels its board already has, by `labelId` (the `label_id` monday_item_get and monday_board_get give). No label is ever created.",
    z.object({ itemId: idSchema, columnId: columnIdSchema, labelId: z.number().int().min(0) }),
    columnHandler(planStatus),
  );

  registerWriteTool(
    "monday_item_assign",
    { mutates: "monday.item.assign", recoverable: false, ...columnGuards(planAssignment) },
    "Set a people column of a monday.com item. monday.com REPLACES everyone in it: `userIds` and `teamIds` together are who is assigned afterwards, so include those who should stay. With `userIds` empty and no `teamIds` the column is emptied.",
    z.object({
      itemId: idSchema,
      columnId: columnIdSchema,
      userIds: memberIds,
      teamIds: memberIds.optional(),
    }),
    columnHandler(planAssignment),
  );
}

export function registerWriteTools(writes: Writes): void {
  registerAdditions(writes);
  registerColumnWrites(writes);
}
