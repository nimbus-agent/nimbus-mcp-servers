/** Read tools: pages, databases, blocks and comments. */

import { z } from "zod";
import {
  mcpJsonResult as jsonResult,
  mcpJsonResultFromTextIfOk,
  parseJsonTextIfOk,
  putOptionalNonEmptyString,
} from "../../../../shared/mcp-tool-kit.ts";
import type { NotionRegistrars } from "./registrars.ts";
import { notionFetch } from "./rest.ts";

export function registerReadTools(kit: NotionRegistrars): void {
  const { reg } = kit;

  const notionSearchSchema = z.object({
    query: z.string().optional(),
    pageSize: z.number().int().min(1).max(100).optional(),
    startCursor: z.string().optional(),
  });

  function notionSearchPostBody(
    objectValue: "page" | "database",
    parsed: z.infer<typeof notionSearchSchema>,
  ): Record<string, unknown> {
    const body: Record<string, unknown> = {
      filter: { property: "object", value: objectValue },
      page_size: parsed.pageSize ?? 50,
    };
    putOptionalNonEmptyString(body, "query", parsed.query);
    putOptionalNonEmptyString(body, "start_cursor", parsed.startCursor);
    return body;
  }

  reg(
    "notion_page_list",
    "Search Notion pages the integration can access (POST /v1/search, object filter page).",
    notionSearchSchema,
    async (parsed) => {
      const body = notionSearchPostBody("page", parsed);
      const res = await notionFetch("/search", { method: "POST", body: JSON.stringify(body) });
      return mcpJsonResultFromTextIfOk("Notion", res);
    },
  );

  const notionPageIdSchema = z.object({ pageId: z.string().min(1) });

  reg(
    "notion_page_get",
    "Retrieve a Notion page and its direct child blocks.",
    notionPageIdSchema,
    async (parsed) => {
      const id = encodeURIComponent(parsed.pageId);
      const page = await notionFetch(`/pages/${id}`);
      const blocks = await notionFetch(`/blocks/${id}/children?page_size=100`);
      return jsonResult({
        page: parseJsonTextIfOk("Notion", page),
        blockChildren: parseJsonTextIfOk("Notion blocks", blocks),
      });
    },
  );

  reg(
    "notion_database_list",
    "Search Notion databases (POST /v1/search, object filter database).",
    notionSearchSchema,
    async (parsed) => {
      const body = notionSearchPostBody("database", parsed);
      const res = await notionFetch("/search", { method: "POST", body: JSON.stringify(body) });
      return mcpJsonResultFromTextIfOk("Notion", res);
    },
  );

  const notionDatabaseQuerySchema = z.object({
    databaseId: z.string().min(1),
    pageSize: z.number().int().min(1).max(100).optional(),
    startCursor: z.string().optional(),
  });

  reg(
    "notion_database_query",
    "Query a Notion database (POST /v1/databases/{id}/query).",
    notionDatabaseQuerySchema,
    async (parsed) => {
      const id = encodeURIComponent(parsed.databaseId);
      const body: Record<string, unknown> = {
        page_size: parsed.pageSize ?? 50,
      };
      putOptionalNonEmptyString(body, "start_cursor", parsed.startCursor);
      const res = await notionFetch(`/databases/${id}/query`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      return mcpJsonResultFromTextIfOk("Notion", res);
    },
  );

  const notionBlockPagedSchema = z.object({
    blockId: z.string().min(1),
    pageSize: z.number().int().min(1).max(100).optional(),
    startCursor: z.string().optional(),
  });

  reg(
    "notion_block_children",
    "List child blocks of a block or page (GET /v1/blocks/{id}/children).",
    notionBlockPagedSchema,
    async (parsed) => {
      const id = encodeURIComponent(parsed.blockId);
      const qs = new URLSearchParams({
        page_size: String(parsed.pageSize ?? 50),
      });
      if (parsed.startCursor !== undefined && parsed.startCursor !== "") {
        qs.set("start_cursor", parsed.startCursor);
      }
      const res = await notionFetch(`/blocks/${id}/children?${qs.toString()}`);
      return mcpJsonResultFromTextIfOk("Notion", res);
    },
  );

  reg(
    "notion_comment_list",
    "List comments for a block or page (GET /v1/comments).",
    notionBlockPagedSchema,
    async (parsed) => {
      const qs = new URLSearchParams({
        block_id: parsed.blockId,
        page_size: String(parsed.pageSize ?? 50),
      });
      if (parsed.startCursor !== undefined && parsed.startCursor !== "") {
        qs.set("start_cursor", parsed.startCursor);
      }
      const res = await notionFetch(`/comments?${qs.toString()}`);
      return mcpJsonResultFromTextIfOk("Notion", res);
    },
  );
}
