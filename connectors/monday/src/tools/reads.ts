/** Boards, items and users. */

import { z } from "zod";
import { arrayOf } from "../../../../shared/capped-list.ts";
import { pick } from "../../../../shared/json-reply.ts";
import {
  type createZodToolRegistrar,
  mcpJsonResult as jsonResult,
} from "../../../../shared/mcp-tool-kit.ts";
import { asRecord } from "../../../../shared/search-filter.ts";
import { idSchema } from "../args.ts";
import { mondayRead } from "../client.ts";
import {
  BOARD_GET,
  BOARD_LIST,
  ITEM_GET,
  ITEM_PAGE,
  NEXT_ITEM_PAGE,
  USERS_BY_EMAIL,
  USERS_BY_NAME,
} from "../queries.ts";
import { shapeBoard, shapeBoardDetail, shapeItem, shapeItemRow } from "../shapes.ts";

type Registrar = ReturnType<typeof createZodToolRegistrar>;

/** Board kinds that hold no work items. */
const NOT_ITEM_BOARDS: ReadonlySet<unknown> = new Set(["document", "custom_object"]);

const NEWEST_CHANGE_FIRST = { order_by: [{ column_id: "__last_updated__", direction: "desc" }] };

/** The first of what an `ids:` query found, or a refusal naming what was asked for. */
function only(found: unknown, what: string): unknown {
  const first = arrayOf(found)[0];
  if (first === undefined) throw new Error(`monday.com: no ${what} that this token can see`);
  return first;
}

async function itemPage(boardId: string, limit: number, cursor: string | undefined) {
  if (cursor !== undefined) {
    const data = await mondayRead(NEXT_ITEM_PAGE, { cursor, limit });
    return data["next_items_page"];
  }
  const data = await mondayRead(ITEM_PAGE, { ids: [boardId], limit, query: NEWEST_CHANGE_FIRST });
  return asRecord(only(data["boards"], `board ${boardId}`))?.["items_page"];
}

function registerBoardReads(reg: Registrar): void {
  reg(
    "monday_board_list",
    "List the monday.com boards this token can see, one page: `limit` 1-100 (default 25), `page` from 1. Document and custom-object boards are left out. `next_page` is null on the last page.",
    z.object({
      limit: z.number().int().min(1).max(100).optional(),
      page: z.number().int().min(1).optional(),
    }),
    async (p) => {
      const limit = p.limit ?? 25;
      const page = p.page ?? 1;
      const data = await mondayRead(BOARD_LIST, { limit, page });
      const boards = arrayOf(data["boards"]);
      return jsonResult({
        boards: boards.filter((b) => !NOT_ITEM_BOARDS.has(asRecord(b)?.["type"])).map(shapeBoard),
        page,
        next_page: boards.length === limit ? page + 1 : null,
      });
    },
  );

  reg(
    "monday_board_get",
    "Get one monday.com board by id: its groups, its columns (id, title, type) and, for each status column, the labels with their ids and which of them mean done. Archived columns and groups are left out.",
    z.object({ boardId: idSchema }),
    async (p) => {
      const data = await mondayRead(BOARD_GET, { ids: [p.boardId] });
      return jsonResult(shapeBoardDetail(only(data["boards"], `board ${p.boardId}`)));
    },
  );
}

function registerItemReads(reg: Registrar): void {
  reg(
    "monday_item_list",
    "List the items of one monday.com board, most recently changed first, one page: `limit` 1-100 (default 50). For the next page pass the reply's `cursor` with the same `boardId`; it is null on the last page and expires after 60 minutes. Subitems are not listed; monday_item_get names an item's subitems.",
    z.object({
      boardId: idSchema,
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().min(1).max(4096).optional(),
    }),
    async (p) => {
      const page = asRecord(await itemPage(p.boardId, p.limit ?? 50, p.cursor));
      return jsonResult({
        items: arrayOf(page?.["items"]).map(shapeItemRow),
        cursor: page?.["cursor"] ?? null,
      });
    },
  );

  reg(
    "monday_item_get",
    "Get one monday.com item by id: its board's id and name, every column's id, title, type and value, the labels of its status columns, its subitems and its latest 20 comments.",
    z.object({ itemId: idSchema }),
    async (p) => {
      const data = await mondayRead(ITEM_GET, { ids: [p.itemId] });
      return jsonResult(shapeItem(only(data["items"], `item ${p.itemId}`)));
    },
  );
}

function registerUserReads(reg: Registrar): void {
  reg(
    "monday_user_search",
    "Find monday.com users by name, or by exact email address when `query` holds an `@`. Returns each user's id, name and email; the id is what monday_item_assign takes.",
    z.object({
      query: z.string().min(1).max(255),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    async (p) => {
      const limit = p.limit ?? 25;
      const data = p.query.includes("@")
        ? await mondayRead(USERS_BY_EMAIL, { emails: [p.query], limit })
        : await mondayRead(USERS_BY_NAME, { name: p.query, limit });
      return jsonResult({
        users: arrayOf(data["users"]).map((u) => pick(u, ["id", "name", "email"])),
      });
    },
  );
}

export function registerReadTools(reg: Registrar): void {
  registerBoardReads(reg);
  registerItemReads(reg);
  registerUserReads(reg);
}
