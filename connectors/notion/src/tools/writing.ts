/** Write tools: creating and updating pages, appending blocks and commenting. */

import { z } from "zod";
import { parseCitationsJson } from "../../../../shared/kb-markdown.ts";
import { mcpJsonResultFromTextIfOk } from "../../../../shared/mcp-tool-kit.ts";
import { buildNotionKbPageBody } from "../kb-append.ts";
import type { NotionRegistrars } from "./registrars.ts";
import { notionFetch, richText } from "./rest.ts";

export function registerPageWriteTools(kit: NotionRegistrars): void {
  const { registerWriteTool } = kit;

  const notionPageCreateSchema = z.object({
    parentPageId: z.string().min(1),
    title: z.string().min(1),
    titlePropertyName: z.string().min(1).optional(),
  });

  registerWriteTool(
    "notion_page_create",
    {
      mutates: "notion.page.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "page", value: p.parentPageId }),
    },
    "Create a page under a parent page (POST /v1/pages).",
    notionPageCreateSchema,
    async (parsed) => {
      const prop = parsed.titlePropertyName ?? "title";
      const body = {
        parent: { page_id: parsed.parentPageId },
        properties: {
          [prop]: {
            title: richText(parsed.title),
          },
        },
      };
      const res = await notionFetch("/pages", { method: "POST", body: JSON.stringify(body) });
      return mcpJsonResultFromTextIfOk("Notion", res);
    },
  );

  const notionKbAppendSchema = z.object({
    databaseId: z.string().min(1),
    title: z.string().min(1),
    bodyMarkdown: z.string().min(1),
    citationsJson: z.string().optional(),
    titlePropertyName: z.string().min(1).optional(),
  });

  registerWriteTool(
    "notion_kb_append",
    {
      mutates: "notion.knowledge.write",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "database", value: p.databaseId }),
    },
    "Create a knowledge-base page in a database from simple markdown + citations (POST /v1/pages). " +
      "Used by Nimbus tribal-knowledge capture; the destination database is supplied by the gateway from local config only.",
    notionKbAppendSchema,
    async (parsed) => {
      const body = buildNotionKbPageBody({
        databaseId: parsed.databaseId,
        title: parsed.title,
        bodyMarkdown: parsed.bodyMarkdown,
        citations: parseCitationsJson(parsed.citationsJson ?? "[]"),
        ...(parsed.titlePropertyName === undefined
          ? {}
          : { titlePropertyName: parsed.titlePropertyName }),
      });
      const res = await notionFetch("/pages", { method: "POST", body: JSON.stringify(body) });
      return mcpJsonResultFromTextIfOk("Notion", res);
    },
  );

  const notionPageUpdateSchema = z.object({
    pageId: z.string().min(1),
    propertiesJson: z.string().min(1),
  });

  registerWriteTool(
    "notion_page_update",
    {
      mutates: "notion.page.update",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "page", value: p.pageId }),
    },
    "Update page properties (PATCH /v1/pages/{id}). Pass properties JSON as string.",
    notionPageUpdateSchema,
    async (parsed) => {
      let props: unknown;
      try {
        props = JSON.parse(parsed.propertiesJson) as unknown;
      } catch {
        throw new Error("propertiesJson must be valid JSON");
      }
      if (props === null || typeof props !== "object" || Array.isArray(props)) {
        throw new Error("propertiesJson must be a JSON object");
      }
      const id = encodeURIComponent(parsed.pageId);
      const res = await notionFetch(`/pages/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ properties: props }),
      });
      return mcpJsonResultFromTextIfOk("Notion", res);
    },
  );
}

export function registerBlockAndCommentTools(kit: NotionRegistrars): void {
  const { registerWriteTool } = kit;

  const notionBlockAppendSchema = z.object({
    parentBlockId: z.string().min(1),
    childrenJson: z.string().min(1),
  });

  registerWriteTool(
    "notion_block_append",
    {
      mutates: "notion.block.append",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "block", value: p.parentBlockId }),
    },
    "Append blocks to a parent block (PATCH /v1/blocks/{id}/children). childrenJson is a JSON array of block objects.",
    notionBlockAppendSchema,
    async (parsed) => {
      let children: unknown;
      try {
        children = JSON.parse(parsed.childrenJson) as unknown;
      } catch {
        throw new Error("childrenJson must be valid JSON");
      }
      if (!Array.isArray(children)) {
        throw new TypeError("childrenJson must be a JSON array");
      }
      const id = encodeURIComponent(parsed.parentBlockId);
      const res = await notionFetch(`/blocks/${id}/children`, {
        method: "PATCH",
        body: JSON.stringify({ children }),
      });
      return mcpJsonResultFromTextIfOk("Notion", res);
    },
  );

  const notionCommentCreateSchema = z.object({
    pageId: z.string().min(1),
    text: z.string().min(1),
  });

  registerWriteTool(
    "notion_comment_create",
    {
      mutates: "notion.comment.create",
      recoverable: true,
      scopeTargetOf: (p) => ({ kind: "page", value: p.pageId }),
    },
    "Create a comment thread on a page (POST /v1/comments).",
    notionCommentCreateSchema,
    async (parsed) => {
      const body = {
        parent: { page_id: parsed.pageId },
        rich_text: richText(parsed.text),
      };
      const res = await notionFetch("/comments", { method: "POST", body: JSON.stringify(body) });
      return mcpJsonResultFromTextIfOk("Notion", res);
    },
  );
}
