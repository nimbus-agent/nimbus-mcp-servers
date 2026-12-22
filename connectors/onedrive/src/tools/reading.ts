/** Listing, reading, downloading and searching items. */

import { z } from "zod";
import { mcpJsonResult, requireProcessEnv } from "../../../../shared/mcp-tool-kit.ts";
import { fetchWithSignedHandoff } from "../../../../shared/signed-download.ts";
import { GRAPH, graphRequest } from "./graph.ts";
import type { OnedriveRegistrars } from "./registrars.ts";

export function registerReadTools(kit: OnedriveRegistrars): void {
  const { reg, registerOnedriveTool } = kit;

  const onedriveItemListArgs = z.object({
    parentId: z.string().min(1).optional(),
    pageSize: z.number().int().min(1).max(200).optional(),
    nextLink: z.url().optional(),
  });

  registerOnedriveTool(
    "onedrive_item_list",
    "List drive items under root or a folder (by parentId). Use nextLink from prior response for pagination.",
    onedriveItemListArgs,
    (data) => {
      if (data.nextLink !== undefined && data.nextLink !== "") {
        return data.nextLink;
      }
      const pageSize = data.pageSize ?? 50;
      if (data.parentId !== undefined && data.parentId !== "") {
        return `/me/drive/items/${encodeURIComponent(data.parentId)}/children?$top=${String(pageSize)}`;
      }
      return `/me/drive/root/children?$top=${String(pageSize)}`;
    },
  );

  const onedriveItemGetArgs = z.object({
    itemId: z.string().min(1),
  });

  registerOnedriveTool(
    "onedrive_item_get",
    "Get OneDrive item metadata by id (file or folder).",
    onedriveItemGetArgs,
    (data) => `/me/drive/items/${encodeURIComponent(data.itemId)}`,
  );

  const onedriveItemDownloadArgs = z.object({
    itemId: z.string().min(1),
    maxBytes: z
      .number()
      .int()
      .min(1024)
      .max(8 * 1024 * 1024)
      .optional(),
  });

  reg(
    "onedrive_item_download",
    "Download file content as base64 (capped by maxBytes, default 256 KiB). Folders are rejected.",
    onedriveItemDownloadArgs,
    async (data) => {
      const token = requireProcessEnv("MICROSOFT_OAUTH_ACCESS_TOKEN");
      const maxBytes = data.maxBytes ?? 256 * 1024;
      const meta = await graphRequest(
        token,
        `/me/drive/items/${encodeURIComponent(data.itemId)}?$select=id,name,folder,file`,
      );
      if (!meta.ok) {
        throw new Error(`Graph ${String(meta.status)}: ${meta.text.slice(0, 200)}`);
      }
      const m = meta.json;
      if (m === null || typeof m !== "object" || Array.isArray(m)) {
        throw new Error("Invalid metadata response");
      }
      const folder = (m as Record<string, unknown>)["folder"];
      if (folder !== undefined && folder !== null) {
        throw new Error("Item is a folder; download applies to files only");
      }
      // Graph answers /content with a 302 to a pre-authenticated download URL on another origin.
      // The token goes to Graph only; that URL is fetched without it.
      const res = await fetchWithSignedHandoff(
        "Graph",
        `${GRAPH}/me/drive/items/${encodeURIComponent(data.itemId)}/content`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const buf = await res.arrayBuffer();
      if (!res.ok) {
        const err = new TextDecoder().decode(buf);
        throw new Error(`Graph ${String(res.status)}: ${err.slice(0, 200)}`);
      }
      const truncated = buf.byteLength > maxBytes;
      const slice = truncated ? buf.slice(0, maxBytes) : buf;
      const b64 = Buffer.from(slice).toString("base64");
      const out = {
        itemId: data.itemId,
        encoding: "base64" as const,
        truncated,
        byteLength: buf.byteLength,
        returnedBytes: slice.byteLength,
        content: b64,
      };
      return mcpJsonResult(out);
    },
  );

  const onedriveItemSearchArgs = z.object({
    query: z.string().min(1).max(500),
    pageSize: z.number().int().min(1).max(100).optional(),
    nextLink: z.url().optional(),
  });

  registerOnedriveTool(
    "onedrive_item_search",
    "Search OneDrive under /me/drive/root/search.",
    onedriveItemSearchArgs,
    (data) => {
      if (data.nextLink !== undefined && data.nextLink !== "") {
        return data.nextLink;
      }
      const pageSize = data.pageSize ?? 25;
      const escaped = data.query.replaceAll("'", "''");
      return `/me/drive/root/search(q='${escaped}')?$top=${String(pageSize)}`;
    },
  );
}
