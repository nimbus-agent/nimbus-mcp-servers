/** Read tools: spaces, pages, blog posts and comments. */

import { z } from "zod";
import { mcpJsonResult, mcpJsonResultFromTextIfOk } from "../../../../shared/mcp-tool-kit.ts";
import type { ConfluenceRegistrars } from "./registrars.ts";
import { confFetch } from "./rest.ts";

/** One entry of `confluence_page_get`'s `ancestors`: what a caller needs, not the whole page. */
export interface PageAncestor {
  readonly id: string | null;
  readonly title: string | null;
}

/**
 * Narrow the `ancestors` Confluence expands on a page to `{ id, title }` per entry, in Confluence's
 * order (the space's top-level page first, the page's direct parent last). An ancestor is a whole
 * content object (links, extensions, status); a caller deciding where a page sits needs only its
 * id, and the title is free. An entry without a string id keeps its place with `id: null` rather
 * than being dropped, so the chain is never shorter than Confluence said. A reply with no
 * `ancestors` array is returned as it came: absent stays absent, never an invented `[]`.
 */
export function withAncestorSummaries(page: unknown): unknown {
  if (page === null || typeof page !== "object" || Array.isArray(page)) return page;
  const obj = page as Record<string, unknown>;
  const ancestors = obj["ancestors"];
  if (!Array.isArray(ancestors)) return page;
  const summaries: PageAncestor[] = ancestors.map((a: unknown) => {
    const entry = a !== null && typeof a === "object" ? (a as Record<string, unknown>) : {};
    const id = entry["id"];
    const title = entry["title"];
    return {
      id: typeof id === "string" ? id : null,
      title: typeof title === "string" ? title : null,
    };
  });
  return { ...obj, ancestors: summaries };
}

export function registerReadTools(kit: ConfluenceRegistrars): void {
  const { reg } = kit;

  const confluenceLimitStartSchema = z.object({
    limit: z.number().int().min(1).max(100).optional(),
    start: z.number().int().min(0).optional(),
  });

  reg(
    "confluence_space_list",
    "List Confluence spaces (GET /space).",
    confluenceLimitStartSchema,
    async (parsed) => {
      const qs = new URLSearchParams({
        limit: String(parsed.limit ?? 25),
        start: String(parsed.start ?? 0),
      });
      const res = await confFetch(`/space?${qs.toString()}`);
      return mcpJsonResultFromTextIfOk("Confluence", res);
    },
  );

  const confluenceSpaceContentSchema = z.object({
    spaceKey: z.string().min(1),
    limit: z.number().int().min(1).max(100).optional(),
    start: z.number().int().min(0).optional(),
  });

  reg(
    "confluence_page_list",
    "List pages in a space (GET /content, type=page).",
    confluenceSpaceContentSchema,
    async (parsed) => {
      const qs = new URLSearchParams({
        type: "page",
        spaceKey: parsed.spaceKey,
        limit: String(parsed.limit ?? 50),
        start: String(parsed.start ?? 0),
        expand: "history.lastUpdated,version",
      });
      const res = await confFetch(`/content?${qs.toString()}`);
      return mcpJsonResultFromTextIfOk("Confluence", res);
    },
  );

  const confluencePageIdSchema = z.object({ pageId: z.string().min(1) });

  reg(
    "confluence_page_get",
    "Get a Confluence page with body.storage (GET /content/{id}). ancestors lists the pages above it as { id, title }, the top-level page first and the direct parent last.",
    confluencePageIdSchema,
    async (parsed) => {
      const id = encodeURIComponent(parsed.pageId);
      const res = await confFetch(
        `/content/${id}?expand=body.storage,version,history.lastUpdated,space,ancestors`,
      );
      if (!res.ok) {
        throw new Error(`Confluence ${String(res.status)}: ${res.text.slice(0, 400)}`);
      }
      let page: unknown;
      try {
        page = JSON.parse(res.text) as unknown;
      } catch {
        throw new Error("Confluence: invalid JSON response");
      }
      return mcpJsonResult(withAncestorSummaries(page));
    },
  );

  reg(
    "confluence_blogpost_list",
    "List blog posts in a space (GET /content, type=blogpost).",
    confluenceSpaceContentSchema,
    async (parsed) => {
      const qs = new URLSearchParams({
        type: "blogpost",
        spaceKey: parsed.spaceKey,
        limit: String(parsed.limit ?? 25),
        start: String(parsed.start ?? 0),
        expand: "history.lastUpdated,version",
      });
      const res = await confFetch(`/content?${qs.toString()}`);
      return mcpJsonResultFromTextIfOk("Confluence", res);
    },
  );

  const confluencePostIdSchema = z.object({ postId: z.string().min(1) });

  reg(
    "confluence_blogpost_get",
    "Get a blog post by id (GET /content/{id}).",
    confluencePostIdSchema,
    async (parsed) => {
      const id = encodeURIComponent(parsed.postId);
      const res = await confFetch(
        `/content/${id}?expand=body.storage,version,history.lastUpdated,space`,
      );
      return mcpJsonResultFromTextIfOk("Confluence", res);
    },
  );

  const confluenceCommentListSchema = z.object({
    pageId: z.string().min(1),
    limit: z.number().int().min(1).max(100).optional(),
    start: z.number().int().min(0).optional(),
  });

  reg(
    "confluence_comment_list",
    "List footer comments on a page (GET /content/{id}/child/comment).",
    confluenceCommentListSchema,
    async (parsed) => {
      const id = encodeURIComponent(parsed.pageId);
      const qs = new URLSearchParams({
        limit: String(parsed.limit ?? 50),
        start: String(parsed.start ?? 0),
        expand: "body.storage,version",
      });
      const res = await confFetch(`/content/${id}/child/comment?${qs.toString()}`);
      return mcpJsonResultFromTextIfOk("Confluence", res);
    },
  );
}
